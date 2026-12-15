// lib/delivery/claim-verification.ts — Flowmerce
//
// Vérification d'une réclamation auprès du transporteur, au moment de sa
// soumission (lib/services/return-submission.ts). Serveur uniquement.
//
// Ne s'applique qu'aux marchands qui ont une intégration active chez un
// transporteur capable de vérifier un colis (`capabilities.verifyShipment`) ;
// pour les autres, `verifyClaimShipment` répond `skipped` et la soumission se
// déroule exactement comme avant. Le premier transporteur connecté, dans
// l'ordre du catalogue (lib/delivery/providers), est interrogé.
//
//   0. Transporteur qui exige le téléphone du client (`requiresCustomerPhone`)
//      et réclamation sans téléphone utilisable : refus, rien n'est créé et le
//      transporteur n'est pas appelé. La soumission fait déjà ce contrôle
//      avant ses limites de tentatives (lib/delivery/customer-phone) ; il est
//      gardé ici pour tout autre appelant.
//   1. Colis d'origine de la commande (`findOriginalShipment`), avec le n° de
//      suivi transmis par la boutique s'il y en a un (le transporteur qui
//      sait lire un colis par son n° de suivi l'utilise). Introuvable ou
//      plusieurs : PARCEL_NOT_FOUND, la réclamation est créée.
//   2. Colis retourné → refus ; colis pas encore livré → refus. Rien n'est créé.
//   3. Téléphone et produit comparés, si le transporteur les fournit : écarts
//      signalés, jamais bloquants. Sans SKU chez le transporteur, le produit
//      est rapproché par son nom.
//   4. Transporteur injoignable, lent, saturé ou clé refusée : UNVERIFIED, la
//      réclamation est créée. Sur une clé refusée, l'intégration passe « à
//      reconnecter ».
//   5. Colis non vérifiable automatiquement (`unverified`, NOEST : sans n° de
//      suivi, référence différente du n° de commande, livré puis retourné) :
//      UNVERIFIED, la réclamation est créée et traitée à la main. Référence
//      différente : écart REFERENCE_MISMATCH ; téléphone comparé s'il a été lu.
//
// Données personnelles : les téléphones et noms renvoyés par le transporteur ne
// servent qu'à la comparaison. Ils ne sont ni conservés, ni journalisés.

import type { ClaimShipmentFlag, ClaimVerificationStatus, DeliveryProvider } from '@prisma/client'
import { log } from '@/lib/logger'
import { DELIVERY_ADAPTERS } from './adapters'
import { getActiveDeliveryCredentials, type ActiveCredentialsResult } from './credentials'
import { markDeliveryIntegrationUnverified } from './integrations'
import { DELIVERY_PROVIDER_KEYS } from './providers'
import type { OriginalShipmentLookup, ShipmentProduct } from './types'

/** Budget total de la vérification (recherche + détail du colis). */
export const VERIFICATION_TIMEOUT_MS = 10_000

export const SHIPMENT_BLOCK_MESSAGES = {
  PARCEL_NOT_DELIVERED:    "Votre colis n'a pas encore été livré.",
  PARCEL_RETURNED:         "Ce colis n'a pas été livré.",
  CUSTOMER_PHONE_REQUIRED: 'Le numéro de téléphone est obligatoire pour cette demande. Indiquez celui utilisé pour la commande.',
} as const

/** Chiffres minimum d'un téléphone utilisable (numéro algérien sans indicatif : 9). */
const MIN_PHONE_DIGITS = 9

export type ShipmentBlockCode = keyof typeof SHIPMENT_BLOCK_MESSAGES

/** Téléphone utilisable pour retrouver le client chez le transporteur (au moins 9 chiffres). */
export function isUsableCustomerPhone(phone: string | null | undefined): boolean {
  return (phone ?? '').replace(/\D/g, '').length >= MIN_PHONE_DIGITS
}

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
  /** N° de suivi du colis d'origine, facultatif (`tracking_number`). */
  trackingNumber?: string | null
  /** Date de commande de la réclamation : resserre la recherche par n° de commande. */
  orderDate?:      Date | null
  /**
   * Transporteur à interroger en priorité : celui chez qui le portail de
   * retour sans compte a retrouvé le colis. Ignoré s'il n'est plus connecté
   * (on retombe sur la règle commune). Absent : règle commune.
   */
  provider?:       DeliveryProvider | null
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
export function matchProduct<P extends ShipmentProduct>(
  products: readonly P[],
  wanted:   { sku: string | null; name: string | null },
): P | null {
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

function emptyRecord(provider: DeliveryProvider, orderId: string): Omit<ClaimShipmentRecord, 'verificationStatus'> {
  return {
    provider,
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
 * Vérifie la réclamation auprès du transporteur du marchand. Ne lève pas :
 * toute erreur du transporteur ou de lecture des identifiants donne
 * UNVERIFIED. Seule une erreur de base de données sur la lecture de
 * l'intégration est propagée.
 */
export async function verifyClaimShipment(input: VerifyClaimShipmentInput): Promise<ShipmentVerification> {
  // Portail sans compte : le transporteur qui a trouvé le colis passe en tête.
  const order = input.provider && DELIVERY_PROVIDER_KEYS.includes(input.provider)
    ? [input.provider, ...DELIVERY_PROVIDER_KEYS.filter((p) => p !== input.provider)]
    : DELIVERY_PROVIDER_KEYS
  for (const provider of order) {
    if (!DELIVERY_ADAPTERS[provider].capabilities.verifyShipment) continue
    const creds = await getActiveDeliveryCredentials(input.vendorId, provider)
    if (!creds.ok && creds.reason === 'not_connected') continue
    if (DELIVERY_ADAPTERS[provider].requiresCustomerPhone && !isUsableCustomerPhone(input.customerPhone)) {
      return block(input.vendorId, provider, 'CUSTOMER_PHONE_REQUIRED')
    }
    return verifyWith(provider, creds, input)
  }
  return { outcome: 'skipped' }
}

async function verifyWith(
  provider: DeliveryProvider,
  creds:    ActiveCredentialsResult,
  input:    VerifyClaimShipmentInput,
): Promise<ShipmentVerification> {
  const base = emptyRecord(provider, input.orderId)
  const done = (shipment: ClaimShipmentRecord, reason?: string): ShipmentVerification => {
    log.info('delivery.claim_verification', {
      vendorId: input.vendorId,
      provider,
      status:   shipment.verificationStatus,
      flags:    shipment.flags,
      ...(reason ? { reason } : {}),
    })
    return { outcome: 'recorded', shipment }
  }

  if (!creds.ok) {
    return done({ ...base, verificationStatus: 'UNVERIFIED' }, 'credentials_unreadable')
  }

  const signal = AbortSignal.timeout(VERIFICATION_TIMEOUT_MS)
  let lookup: OriginalShipmentLookup
  try {
    lookup = await DELIVERY_ADAPTERS[provider].findOriginalShipment(creds.credentials, input.orderId, {
      signal,
      trackingNumber: input.trackingNumber?.trim() || null,
      orderDate:      input.orderDate && !Number.isNaN(input.orderDate.getTime()) ? input.orderDate : null,
    })
  } catch {
    // Le contrat dit « ne lève jamais » : filet de sécurité.
    lookup = { status: 'error', code: 'internal', parcel: null }
  }

  switch (lookup.status) {
    case 'not_found':
    case 'multiple':
      return done({ ...base, verificationStatus: 'PARCEL_NOT_FOUND', verifiedAt: new Date() }, lookup.status)

    case 'error': {
      if (lookup.code === 'unauthorized') {
        await markDeliveryIntegrationUnverified(input.vendorId, provider).catch((e) =>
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
          externalParcelId:   lookup.parcel?.externalParcelId ?? null,
          trackingNumber:     lookup.parcel?.trackingNumber ?? null,
          verificationStatus: 'UNVERIFIED',
        },
        lookup.code,
      )
    }

    case 'unverified': {
      const flags: ClaimShipmentFlag[] = []
      if (lookup.reason === 'reference_mismatch') flags.push('REFERENCE_MISMATCH')
      if (lookup.customerPhones !== null && phoneMatches(input.customerPhone, lookup.customerPhones) === false) {
        flags.push('PHONE_MISMATCH')
      }
      return done(
        {
          ...base,
          externalParcelId:   lookup.parcel?.externalParcelId ?? null,
          trackingNumber:     lookup.parcel?.trackingNumber ?? null,
          verificationStatus: 'UNVERIFIED',
          flags,
          verifiedAt:         lookup.parcel ? new Date() : null,
        },
        lookup.reason,
      )
    }

    case 'found': {
      const parcel = lookup.shipment
      if (parcel.returned)   return block(input.vendorId, provider, 'PARCEL_RETURNED')
      if (!parcel.delivered) return block(input.vendorId, provider, 'PARCEL_NOT_DELIVERED')

      const flags: ClaimShipmentFlag[] = []

      if (parcel.customerPhones !== null) {
        if (phoneMatches(input.customerPhone, parcel.customerPhones) === false) flags.push('PHONE_MISMATCH')
      }

      const product = parcel.products === null
        ? null
        : matchProduct(parcel.products, { sku: parcel.productSkus ? input.productSku : null, name: input.productName })
      if (parcel.products !== null && !product) flags.push('PRODUCT_NOT_MATCHED')

      return done({
        ...base,
        externalParcelId:   parcel.externalParcelId,
        trackingNumber:     parcel.trackingNumber,
        matchedProductSku:  product?.productSku?.trim() || null,
        matchedProductName: product?.productName?.trim() || null,
        deliveredAt:        parcel.deliveredAt,
        verificationStatus: 'VERIFIED',
        flags,
        verifiedAt:         new Date(),
      })
    }
  }
}

function block(vendorId: string, provider: DeliveryProvider, code: ShipmentBlockCode): ShipmentVerification {
  log.info('delivery.claim_verification', { vendorId, provider, blocked: code })
  return { outcome: 'blocked', code, message: SHIPMENT_BLOCK_MESSAGES[code] }
}
