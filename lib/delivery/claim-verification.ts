// lib/delivery/claim-verification.ts — Flowmerce
//
// Vérification d'une réclamation auprès du transporteur, au moment de sa
// soumission (lib/services/return-submission.ts). Serveur uniquement.
//
// Ne s'applique qu'aux marchands qui ont une intégration ZR Express active ;
// pour les autres, `verifyClaimShipment` répond `skipped` et la soumission se
// déroule exactement comme avant.
//
//   1. Colis : POST /parcels/search sur `externalId = orderId`. Seuls les envois
//      normaux comptent (type « standard », hors retour). Zéro ou plusieurs :
//      PARCEL_NOT_FOUND, la réclamation est créée.
//   2. Détail : GET /parcels/{id}, pour les produits commandés.
//   3. Colis retourné → refus ; colis pas encore livré → refus. Rien n'est créé.
//   4. Téléphone et produit comparés : écarts signalés, jamais bloquants.
//   5. ZR injoignable, lent, saturé ou clé refusée : UNVERIFIED, la réclamation
//      est créée. Sur une clé refusée, l'intégration passe « à reconnecter ».
//
// Données personnelles : les téléphones et noms renvoyés par ZR ne servent qu'à
// la comparaison. Ils ne sont ni conservés, ni journalisés.

import type { ClaimShipmentFlag, ClaimVerificationStatus, DeliveryProvider } from '@prisma/client'
import { log } from '@/lib/logger'
import { getActiveDeliveryCredentials } from './credentials'
import { markDeliveryIntegrationUnverified } from './integrations'
import {
  findParcelByExternalId,
  getParcel,
  ZrExpressError,
  type ZrOrderedProduct,
  type ZrParcel,
  type ZrParcelSummary,
} from './zr-express/client'

/** Budget total de la vérification (recherche + détail du colis). */
export const VERIFICATION_TIMEOUT_MS = 10_000

const PROVIDER: DeliveryProvider = 'ZR_EXPRESS'

export const SHIPMENT_BLOCK_MESSAGES = {
  PARCEL_NOT_DELIVERED: "Votre colis n'a pas encore été livré.",
  PARCEL_RETURNED:      "Ce colis n'a pas été livré.",
} as const

export type ShipmentBlockCode = keyof typeof SHIPMENT_BLOCK_MESSAGES

/** Colis rattaché à une réclamation, tel qu'il est enregistré (ClaimShipment). */
export interface ClaimShipmentRecord {
  provider:           DeliveryProvider
  externalParcelId:   string | null
  trackingNumber:     string | null
  externalOrderId:    string
  matchedProductSku:  string | null
  matchedProductName: string | null
  deliveredAt:        Date | null
  verificationStatus: ClaimVerificationStatus
  flags:              ClaimShipmentFlag[]
  verifiedAt:         Date | null
}

export type ShipmentVerification =
  /** Aucune intégration active : comportement d'origine. */
  | { outcome: 'skipped' }
  /** Soumission refusée, aucune réclamation créée. */
  | { outcome: 'blocked'; code: ShipmentBlockCode; message: string }
  /** Réclamation à créer, avec ce colis. */
  | { outcome: 'recorded'; shipment: ClaimShipmentRecord }

export interface VerifyClaimShipmentInput {
  vendorId:      string
  orderId:       string
  customerPhone: string | null
  productSku:    string | null
  productName:   string | null
}

// ── Comparaisons (pures) ─────────────────────────────────────────────────────

const PHONE_DIGITS = 9

/** 9 derniers chiffres d'un numéro, ou `null` s'il ne contient aucun chiffre. */
export function phoneKey(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '')
  return digits ? digits.slice(-PHONE_DIGITS) : null
}

/**
 * `null` si la réclamation n'a pas de téléphone (rien à comparer), sinon vrai
 * si ses 9 derniers chiffres sont ceux de l'un des numéros du colis.
 */
export function phoneMatches(
  claimPhone:   string | null | undefined,
  parcelPhones: ReadonlyArray<string | null | undefined>,
): boolean | null {
  const wanted = phoneKey(claimPhone)
  if (!wanted) return null
  return parcelPhones.some((p) => phoneKey(p) === wanted)
}

/**
 * Minuscules, sans accents ; toute suite de caractères qui ne sont ni des
 * lettres ni des chiffres (ponctuation, tirets, symboles, espaces) devient une
 * espace ; espaces multiples réduits, sans espaces aux bords.
 *
 * Boutique et transporteur ne séparent pas le nom de la variante de la même
 * façon : « Produit — 05 Teinte » chez l'une, « Produit 05 Teinte » chez
 * l'autre. Seuls les mots comptent.
 */
export function normalizeProductName(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Produit réclamé dans le colis.
 *
 * SKU fourni : il fait référence. Seul un produit du colis portant exactement
 * ce `productSku` est retenu ; sinon aucun, sans repli sur le nom (un SKU faux
 * ne doit pas aboutir au rapprochement d'un autre produit).
 *
 * Sans SKU, dans cet ordre :
 *   1. nom normalisé égal à celui d'un seul produit du colis ;
 *   2. sinon, le produit unique du colis ;
 *   3. sinon, aucun.
 */
export function matchProduct(
  products: readonly ZrOrderedProduct[],
  wanted:   { sku: string | null; name: string | null },
): ZrOrderedProduct | null {
  const sku = wanted.sku?.trim()
  if (sku) return products.find((p) => p.productSku?.trim() === sku) ?? null

  const name = normalizeProductName(wanted.name)
  if (name) {
    const byName = products.filter((p) => normalizeProductName(p.productName) === name)
    if (byName.length === 1) return byName[0]
  }

  if (products.length === 1) return products[0]
  return null
}

// ── Vérification ─────────────────────────────────────────────────────────────

// ZR renvoie ses dates sans fuseau horaire et avec 7 décimales, par exemple
// « 2026-12-06T11:38:28.9695845 ». `new Date()` lirait une telle chaîne dans
// le fuseau du serveur, et toutes les implémentations n'acceptent pas plus de
// 3 décimales. D'où un format explicite : fraction ramenée à la milliseconde
// (tronquée, pas arrondie), puis lecture en UTC. Un fuseau explicite (Z ou
// ±hh:mm), s'il apparaît un jour, est respecté.
const ZR_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:?\d{2})?$/

/** Date ZR → Date. Vide ou illisible : null (traitée comme absente). */
export function parseZrDate(raw: string | null | undefined): Date | null {
  const m = raw?.trim().match(ZR_DATE_RE)
  if (!m) return null
  const [, y, mo, d, h = '00', mi = '00', sec = '00', frac = '', tz] = m
  const ms   = frac.slice(0, 3).padEnd(3, '0')
  const zone = !tz || tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}.${ms}${zone}`)
  if (Number.isNaN(date.getTime())) return null

  // `Date` reporte silencieusement un 30 février au 2 mars : en UTC, les
  // composantes relues doivent être celles qui ont été écrites.
  if (zone === 'Z' && date.toISOString().slice(0, 19) !== `${y}-${mo}-${d}T${h}:${mi}:${sec}`) return null
  return date
}

function emptyRecord(orderId: string): Omit<ClaimShipmentRecord, 'verificationStatus'> {
  return {
    provider:           PROVIDER,
    externalParcelId:   null,
    trackingNumber:     null,
    externalOrderId:    orderId,
    matchedProductSku:  null,
    matchedProductName: null,
    deliveredAt:        null,
    flags:              [],
    verifiedAt:         null,
  }
}

/**
 * Vérifie la réclamation auprès de ZR Express. Ne lève pas : toute erreur du
 * transporteur ou de lecture des identifiants donne UNVERIFIED. Seule une
 * erreur de base de données sur la lecture de l'intégration est propagée.
 */
export async function verifyClaimShipment(input: VerifyClaimShipmentInput): Promise<ShipmentVerification> {
  const creds = await getActiveDeliveryCredentials(input.vendorId, PROVIDER)
  if (!creds.ok && creds.reason === 'not_connected') return { outcome: 'skipped' }

  const base = emptyRecord(input.orderId)
  const done = (shipment: ClaimShipmentRecord, reason?: string): ShipmentVerification => {
    log.info('delivery.claim_verification', {
      vendorId: input.vendorId,
      provider: PROVIDER,
      status:   shipment.verificationStatus,
      flags:    shipment.flags,
      ...(reason ? { reason } : {}),
    })
    return { outcome: 'recorded', shipment }
  }

  if (!creds.ok) {
    return done({ ...base, verificationStatus: 'UNVERIFIED' }, 'credentials_unreadable')
  }

  const auth   = { secretKey: creds.credentials.secretKey, tenantId: creds.credentials.tenantId }
  const signal = AbortSignal.timeout(VERIFICATION_TIMEOUT_MS)
  let summary: ZrParcelSummary | null = null

  try {
    const found = await findParcelByExternalId(auth, input.orderId, { signal })
    if (found.status !== 'found') {
      return done({ ...base, verificationStatus: 'PARCEL_NOT_FOUND', verifiedAt: new Date() }, found.status)
    }
    summary = found.parcel

    const parcel: ZrParcel = await getParcel(auth, summary.id, { signal })

    if (parseZrDate(parcel.returnedAt) || parseZrDate(parcel.markedAsReturnAt)) {
      return block(input.vendorId, 'PARCEL_RETURNED')
    }
    const deliveredAt = parseZrDate(parcel.deliveredAt)
    if (!deliveredAt) return block(input.vendorId, 'PARCEL_NOT_DELIVERED')

    const flags: ClaimShipmentFlag[] = []

    const phones = parcel.customer?.phone
    const phoneOk = phoneMatches(input.customerPhone, [phones?.number1, phones?.number2, phones?.number3])
    if (phoneOk === false) flags.push('PHONE_MISMATCH')

    const product = matchProduct(parcel.orderedProducts, { sku: input.productSku, name: input.productName })
    if (!product) flags.push('PRODUCT_NOT_MATCHED')

    return done({
      ...base,
      externalParcelId:   parcel.id,
      trackingNumber:     parcel.trackingNumber ?? summary.trackingNumber,
      matchedProductSku:  product?.productSku?.trim() || null,
      matchedProductName: product?.productName?.trim() || null,
      deliveredAt,
      verificationStatus: 'VERIFIED',
      flags,
      verifiedAt:         new Date(),
    })
  } catch (err) {
    const code = err instanceof ZrExpressError ? err.code : 'internal'
    if (code === 'unauthorized') {
      await markDeliveryIntegrationUnverified(input.vendorId, PROVIDER).catch((e) =>
        log.error('delivery.mark_unverified_error', {
          vendorId: input.vendorId,
          err:      e instanceof Error ? e.name : 'unknown',
        }),
      )
    }
    // Colis déjà identifié avant l'erreur : son identifiant est gardé, ses
    // dates non (rien n'a pu être contrôlé).
    return done(
      {
        ...base,
        externalParcelId:   summary?.id ?? null,
        trackingNumber:     summary?.trackingNumber ?? null,
        verificationStatus: 'UNVERIFIED',
      },
      code,
    )
  }
}

function block(vendorId: string, code: ShipmentBlockCode): ShipmentVerification {
  log.info('delivery.claim_verification', { vendorId, provider: PROVIDER, blocked: code })
  return { outcome: 'blocked', code, message: SHIPMENT_BLOCK_MESSAGES[code] }
}
