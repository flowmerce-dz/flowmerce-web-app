// lib/delivery/claim-verification.ts — Flowmerce
//
// Vérification d'une réclamation auprès du transporteur, au moment de sa
// soumission (lib/services/return-submission.ts). Serveur uniquement.
//
// Ne s'applique qu'aux marchands qui ont une intégration active chez un
// transporteur capable de vérifier un colis (`capabilities.verifyShipment`) ;
// pour les autres, `verifyClaimShipment` répond `skipped` et la soumission se
// déroule exactement comme avant.
//
// TOUS les transporteurs connectés du marchand sont interrogés
// (lib/delivery/carrier-search.ts : 10 s au total, en parallèle). Une société
// indiquée — celle qui a retrouvé le colis sur le portail sans compte, sinon
// celle choisie par le client sur le formulaire hébergé — est interrogée
// d'abord (5 s) ; si elle donne un colis livré, les autres ne sont pas
// appelés. L'indication n'est jamais bloquante. Un seul transporteur
// connecté : comportement inchangé.
//
//   0. Un transporteur connecté exige le téléphone du client
//      (`requiresCustomerPhone`) et la réclamation n'a pas de téléphone
//      utilisable : refus, rien n'est créé et aucun transporteur n'est appelé.
//      La soumission fait déjà ce contrôle avant ses limites de tentatives
//      (lib/delivery/customer-phone) ; il est gardé ici pour tout autre appelant.
//   1. Colis d'origine de la commande (`findOriginalShipment`) chez chacun,
//      avec le n° de suivi transmis par la boutique s'il y en a un. Exception,
//      portail sans compte : le transporteur qui a retrouvé le colis le relit
//      par son n° de suivi (`findPortalShipment`), car le colis n'a pas
//      toujours de n° de commande.
//   2. Choix du résultat (`decideClaimShipment`, fonction pure) : colis livré
//      retenu, refus (pas encore livré, retourné), UNVERIFIED (ambigu,
//      transporteur en erreur, colis non vérifiable automatiquement) ou
//      PARCEL_NOT_FOUND. Voir les règles sur la fonction.
//   3. Colis retenu : téléphone et produit comparés, si le transporteur les
//      fournit. Écarts signalés, jamais bloquants. Sans SKU chez le
//      transporteur, le produit est rapproché par son nom.
//   4. Clé refusée : l'intégration de CE transporteur passe « à reconnecter ».
//   5. Colis non vérifiable automatiquement (`unverified`, NOEST : référence
//      différente du n° de commande, livré puis retourné) : UNVERIFIED, la
//      réclamation est créée et traitée à la main. Référence différente :
//      écart REFERENCE_MISMATCH ; téléphone comparé s'il a été lu.
//
// Données personnelles : les téléphones et noms renvoyés par le transporteur ne
// servent qu'à la comparaison. Ils ne sont ni conservés, ni journalisés.

import type { ClaimShipmentFlag, ClaimVerificationStatus, DeliveryProvider } from '@prisma/client'
import { log } from '@/lib/logger'
import { DELIVERY_ADAPTERS } from './adapters'
import { CARRIER_SEARCH_TIMEOUT_MS, searchCarriers, validCarrierHint } from './carrier-search'
import { getActiveDeliveryCredentials, type ActiveCredentialsResult } from './credentials'
import { markDeliveryIntegrationUnverified } from './integrations'
import { DELIVERY_PROVIDER_KEYS } from './providers'
import type { OriginalShipment, OriginalShipmentLookup, ShipmentProduct } from './types'

/**
 * Budget total de la vérification (recherche + détail du colis), tous
 * transporteurs confondus (lib/delivery/carrier-search.ts).
 */
export const VERIFICATION_TIMEOUT_MS = CARRIER_SEARCH_TIMEOUT_MS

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
   * (on retombe sur la règle commune). Absent : règle commune. Prime sur
   * `carrierHint`. Vient de la session en base, jamais du client : avec un
   * n° de suivi, le colis est relu par ce n° (`findPortalShipment`).
   */
  provider?:       DeliveryProvider | null
  /**
   * Société de livraison indiquée par le client (formulaire hébergé), telle
   * que reçue : non fiable. Retenue seulement si c'est un transporteur
   * connecté du marchand ; sinon ignorée, sans erreur. Jamais bloquante.
   */
  carrierHint?:    string | null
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


// ── Choix du résultat (pur) ──────────────────────────────────────────────────

type UnverifiedLookup = Extract<OriginalShipmentLookup, { status: 'unverified' }>
type ErrorLookup      = Extract<OriginalShipmentLookup, { status: 'error' }>

/** Réponse d'un transporteur à la recherche du colis d'origine. */
export interface CarrierLookup {
  provider: DeliveryProvider
  lookup:   OriginalShipmentLookup
  /** Motif du journal à la place du code d'erreur (ex. `credentials_unreadable`). */
  reason?:  string
}

/**
 * Résultat choisi parmi les réponses des transporteurs. `provider` : celui
 * enregistré sur la réclamation (ou journalisé pour un refus).
 */
export type ClaimShipmentDecision =
  /** Règles 1 et 2 : colis livré retenu, téléphone et produit à contrôler. */
  | { kind: 'retained'; rule: 'tracking_match' | 'single_delivered'; provider: DeliveryProvider; shipment: OriginalShipment }
  /** Règles 4 et 5 : soumission refusée, rien n'est créé. */
  | { kind: 'blocked'; code: 'PARCEL_NOT_DELIVERED' | 'PARCEL_RETURNED'; provider: DeliveryProvider }
  /** Règles 3, 5 et 8 : UNVERIFIED sans identifiant de colis. */
  | { kind: 'ambiguous'; reason: 'multiple_delivered' | 'returned_uncertain' | 'search_truncated'; provider: DeliveryProvider }
  /** Règles 6 et 7 (`tracking_missing`) : enregistrement d'un colis non vérifiable. */
  | { kind: 'unverified'; provider: DeliveryProvider; lookup: UnverifiedLookup }
  /** Règle 7 : transporteur en erreur. */
  | { kind: 'error'; provider: DeliveryProvider; lookup: ErrorLookup; reason: string }
  /** Règle 9 : introuvable partout. */
  | { kind: 'not_found'; provider: DeliveryProvider; reason: 'not_found' | 'multiple' }

/** Colis remis au client : livré, et pas revenu ni marqué en retour. */
const isDelivered = (s: OriginalShipment) => s.delivered && !s.returned

/**
 * Choix du résultat d'une vérification. Pure : ni réseau, ni base, ni horloge.
 *
 * `lookups` : réponses dans l'ordre d'interrogation (société indiquée
 * d'abord, puis ordre du catalogue). `hint` : société indiquée, déjà validée.
 * Première règle qui s'applique :
 *
 *   1. n° de suivi fourni, et un colis livré porte exactement ce n° → retenu ;
 *   2. un seul colis livré (non retourné) → retenu ; sauf si un autre
 *      transporteur répond `multiple` → règle 3 ;
 *   3. plusieurs colis livrés → UNVERIFIED, sans identifiant de colis ;
 *   4. un colis en cours de livraison → refus PARCEL_NOT_DELIVERED ;
 *   5. un colis retourné → refus PARCEL_RETURNED si tous les autres ont
 *      répondu avec certitude ; si un autre est en erreur, `unverified` ou
 *      `incomplete`, UNVERIFIED (le produit a pu partir chez cet autre transporteur) ;
 *   6. un `unverified` avec un colis lu (`reference_mismatch`,
 *      `returned_after_delivery`) → enregistré comme tel, avec ses écarts ;
 *   7. un transporteur en erreur, ou `tracking_missing` → UNVERIFIED ;
 *   8. une recherche `incomplete` (Ecotrack, pages non lues) → UNVERIFIED :
 *      l'absence du colis n'est pas prouvée ;
 *   9. sinon → PARCEL_NOT_FOUND.
 *
 * Transporteur enregistré : celui du colis retenu (ou dont les identifiants
 * sont enregistrés) ; sans colis, la société indiquée, sinon celui qui a
 * causé le résultat, sinon le premier du catalogue.
 */
export function decideClaimShipment(
  lookups: readonly CarrierLookup[],
  ctx:     { trackingNumber?: string | null; hint?: DeliveryProvider | null } = {},
): ClaimShipmentDecision {
  const hint = ctx.hint ?? null
  const withoutParcel = (cause: DeliveryProvider) => hint ?? cause

  const delivered = lookups.flatMap((l) =>
    l.lookup.status === 'found' && isDelivered(l.lookup.shipment)
      ? [{ provider: l.provider, shipment: l.lookup.shipment }]
      : [])

  // 1. Le n° de suivi fourni désigne le colis.
  const tracking = ctx.trackingNumber?.trim()
  if (tracking) {
    const match = delivered.find((d) => d.shipment.trackingNumber?.trim() === tracking)
    if (match) return { kind: 'retained', rule: 'tracking_match', ...match }
  }

  // 2. Un seul colis livré, et personne d'autre n'en voit plusieurs.
  const multiple = lookups.some((l) => l.lookup.status === 'multiple')
  if (delivered.length === 1 && !multiple) return { kind: 'retained', rule: 'single_delivered', ...delivered[0] }

  // 3. Plusieurs colis livrés : impossible de choisir.
  if (delivered.length > 0) {
    return { kind: 'ambiguous', reason: 'multiple_delivered', provider: withoutParcel(delivered[0].provider) }
  }

  // 4. Colis en cours de livraison.
  const inTransit = lookups.find((l) => l.lookup.status === 'found' && !l.lookup.shipment.returned)
  if (inTransit) return { kind: 'blocked', code: 'PARCEL_NOT_DELIVERED', provider: inTransit.provider }

  // 5. Colis retourné : certain seulement si tous les autres ont répondu.
  const returned = lookups.find((l) => l.lookup.status === 'found' && l.lookup.shipment.returned)
  if (returned) {
    const uncertain = lookups.some((l) => ['error', 'unverified', 'incomplete'].includes(l.lookup.status))
    return uncertain
      ? { kind: 'ambiguous', reason: 'returned_uncertain', provider: withoutParcel(returned.provider) }
      : { kind: 'blocked', code: 'PARCEL_RETURNED', provider: returned.provider }
  }

  // 6. Colis lu, mais non vérifiable automatiquement.
  for (const l of lookups) {
    if (l.lookup.status === 'unverified' && l.lookup.reason !== 'tracking_missing') {
      return { kind: 'unverified', provider: l.lookup.parcel ? l.provider : withoutParcel(l.provider), lookup: l.lookup }
    }
  }

  // 7. Transporteur en erreur, ou incapable de chercher sans n° de suivi.
  for (const l of lookups) {
    if (l.lookup.status === 'error') {
      return {
        kind:     'error',
        provider: l.lookup.parcel ? l.provider : withoutParcel(l.provider),
        lookup:   l.lookup,
        reason:   l.reason ?? l.lookup.code,
      }
    }
    if (l.lookup.status === 'unverified') {
      return { kind: 'unverified', provider: l.lookup.parcel ? l.provider : withoutParcel(l.provider), lookup: l.lookup }
    }
  }

  // 8. Recherche tronquée : le colis est peut-être dans les pages non lues.
  const incomplete = lookups.find((l) => l.lookup.status === 'incomplete')
  if (incomplete) return { kind: 'ambiguous', reason: 'search_truncated', provider: withoutParcel(incomplete.provider) }

  // 9. Introuvable partout (`not_found` ou `multiple`).
  const cause = lookups.find((l) => l.lookup.status === 'multiple') ?? lookups[0]
  return {
    kind:     'not_found',
    provider: hint ?? cause?.provider ?? DELIVERY_PROVIDER_KEYS[0],
    reason:   cause?.lookup.status === 'multiple' ? 'multiple' : 'not_found',
  }
}

// ── Vérification ─────────────────────────────────────────────────────────────

/**
 * Transporteurs dont `findOriginalShipment` lit déjà le colis par son n° de
 * suivi : ils le gardent aussi pour le portail. NOEST, E-com Delivery et
 * Maystro y distinguent en plus « livré puis retourné » et « référence
 * différente » (UNVERIFIED, traitement manuel), que `findShipmentByTracking` ne
 * rapporte pas.
 */
const ORIGINAL_LOOKUP_ONLY: ReadonlySet<DeliveryProvider> = new Set<DeliveryProvider>(['NOEST', 'MDM', 'ECOM_DELIVERY', 'MAYSTRO'])

/**
 * Colis du portail sans compte, relu par le n° de suivi qui l'a retrouvé : son
 * n° de commande peut manquer (le portail met alors le n° de suivi à la
 * place), et une recherche par n° de commande ne le trouverait pas.
 * `null` : ce transporteur garde `findOriginalShipment`.
 */
async function findPortalShipment(
  provider:       DeliveryProvider,
  credentials:    unknown,
  trackingNumber: string,
  signal:         AbortSignal,
): Promise<OriginalShipmentLookup | null> {
  const adapter = DELIVERY_ADAPTERS[provider]
  if (ORIGINAL_LOOKUP_ONLY.has(provider) || !adapter.findShipmentByTracking) return null
  const lookup = await adapter.findShipmentByTracking(credentials, trackingNumber, { signal })
  return lookup.status === 'error' ? { status: 'error', code: lookup.code, parcel: null } : lookup
}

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
 * Vérifie la réclamation auprès des transporteurs du marchand. Ne lève pas :
 * toute erreur d'un transporteur ou de lecture de ses identifiants donne
 * UNVERIFIED pour lui, sans interrompre les autres. Seule une erreur de base
 * de données sur la lecture des intégrations est propagée.
 */
export async function verifyClaimShipment(input: VerifyClaimShipmentInput): Promise<ShipmentVerification> {
  // Intégrations actives des transporteurs capables de vérifier un colis
  // (identifiants illisibles compris : le transporteur compte, en erreur).
  const candidates = DELIVERY_PROVIDER_KEYS.filter((p) => DELIVERY_ADAPTERS[p].capabilities.verifyShipment)
  const creds = await Promise.all(candidates.map((p) => getActiveDeliveryCredentials(input.vendorId, p)))
  const connected = new Map<DeliveryProvider, ActiveCredentialsResult>()
  candidates.forEach((p, i) => {
    const c = creds[i]
    if (c.ok || c.reason !== 'not_connected') connected.set(p, c)
  })
  const providers = [...connected.keys()]
  if (providers.length === 0) return { outcome: 'skipped' }

  // Un transporteur qui masque le téléphone du colis l'exige, même s'il n'est
  // pas le premier : sans lui, son colis ne pourrait pas être contrôlé.
  const phoneProvider = providers.find((p) => DELIVERY_ADAPTERS[p].requiresCustomerPhone)
  if (phoneProvider && !isUsableCustomerPhone(input.customerPhone)) {
    return block(input.vendorId, phoneProvider, 'CUSTOMER_PHONE_REQUIRED')
  }

  // Portail sans compte : le transporteur qui a trouvé le colis passe en tête ;
  // sinon la société indiquée par le client. Hors des transporteurs connectés :
  // ignorée.
  const hint = validCarrierHint(input.provider, providers) ?? validCarrierHint(input.carrierHint, providers)
  const trackingNumber = input.trackingNumber?.trim() || null
  const orderDate = input.orderDate && !Number.isNaN(input.orderDate.getTime()) ? input.orderDate : null

  const answers = await searchCarriers<CarrierLookup>({
    providers,
    hint,
    query: async (provider, signal) => {
      const c = connected.get(provider)
      if (!c?.ok) {
        return { provider, lookup: { status: 'error', code: 'internal', parcel: null }, reason: 'credentials_unreadable' }
      }
      try {
        // Seul le n° de suivi du portail est fiable, et seulement chez le
        // transporteur qui a retrouvé le colis. Celui de l'API boutique, ou la
        // société indiquée par le client, ne le sont pas.
        const portal = trackingNumber && provider === input.provider
          ? await findPortalShipment(provider, c.credentials, trackingNumber, signal)
          : null
        const lookup = portal ?? await DELIVERY_ADAPTERS[provider].findOriginalShipment(c.credentials, input.orderId, {
          signal,
          trackingNumber,
          orderDate,
        })
        return { provider, lookup }
      } catch {
        // Le contrat dit « ne lève jamais » : filet de sécurité.
        return { provider, lookup: { status: 'error', code: 'internal', parcel: null } }
      }
    },
    conclusive: (r) => r.lookup.status === 'found' && isDelivered(r.lookup.shipment),
    timedOut:   (provider) => ({ provider, lookup: { status: 'error', code: 'timeout', parcel: null } }),
  })
  const lookups = answers.map((a) => a.result)

  // Clé refusée : CETTE intégration seule passe « à reconnecter ».
  await Promise.all(lookups
    .filter((l) => l.lookup.status === 'error' && l.lookup.code === 'unauthorized')
    .map((l) => markDeliveryIntegrationUnverified(input.vendorId, l.provider).catch((e) =>
      log.error('delivery.mark_unverified_error', {
        vendorId: input.vendorId,
        err:      e instanceof Error ? e.name : 'unknown',
      }),
    )))

  // Plusieurs transporteurs connectés : statut de chacun au journal (aucune
  // donnée du colis). Un seul : journal inchangé.
  const searched = providers.length > 1
    ? { searched: lookups.map((l) => ({ provider: l.provider, status: l.lookup.status })), ...(hint ? { hint } : {}) }
    : {}

  return record(decideClaimShipment(lookups, { trackingNumber, hint }), input, searched)
}

function record(
  decision: ClaimShipmentDecision,
  input:    VerifyClaimShipmentInput,
  extra:    Record<string, unknown>,
): ShipmentVerification {
  const base = emptyRecord(decision.provider, input.orderId)
  const done = (shipment: ClaimShipmentRecord, reason?: string): ShipmentVerification => {
    log.info('delivery.claim_verification', {
      vendorId: input.vendorId,
      provider: shipment.provider,
      status:   shipment.verificationStatus,
      flags:    shipment.flags,
      ...(reason ? { reason } : {}),
      ...extra,
    })
    return { outcome: 'recorded', shipment }
  }

  switch (decision.kind) {
    case 'blocked':
      return block(input.vendorId, decision.provider, decision.code, extra)

    case 'not_found':
      return done({ ...base, verificationStatus: 'PARCEL_NOT_FOUND', verifiedAt: new Date() }, decision.reason)

    case 'ambiguous':
      return done({ ...base, verificationStatus: 'UNVERIFIED' }, decision.reason)

    case 'error':
      // Colis déjà identifié avant l'erreur : son identifiant est gardé, ses
      // dates non (rien n'a pu être contrôlé).
      return done(
        {
          ...base,
          externalParcelId:   decision.lookup.parcel?.externalParcelId ?? null,
          trackingNumber:     decision.lookup.parcel?.trackingNumber ?? null,
          verificationStatus: 'UNVERIFIED',
        },
        decision.reason,
      )

    case 'unverified': {
      const { lookup } = decision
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

    case 'retained': {
      const parcel = decision.shipment
      const flags: ClaimShipmentFlag[] = []

      if (parcel.customerPhones !== null) {
        if (phoneMatches(input.customerPhone, parcel.customerPhones) === false) flags.push('PHONE_MISMATCH')
      }

      const product = parcel.products === null
        ? null
        : matchProduct(parcel.products, { sku: parcel.productSkus ? input.productSku : null, name: input.productName })
      if (parcel.products !== null && !product) flags.push('PRODUCT_NOT_MATCHED')

      // Motif journalisé seulement quand plusieurs transporteurs ont répondu.
      return done(
        {
          ...base,
          externalParcelId:   parcel.externalParcelId,
          trackingNumber:     parcel.trackingNumber,
          matchedProductSku:  product?.productSku?.trim() || null,
          matchedProductName: product?.productName?.trim() || null,
          deliveredAt:        parcel.deliveredAt,
          verificationStatus: 'VERIFIED',
          flags,
          verifiedAt:         new Date(),
        },
        'searched' in extra ? decision.rule : undefined,
      )
    }
  }
}

function block(
  vendorId: string,
  provider: DeliveryProvider,
  code:     ShipmentBlockCode,
  extra:    Record<string, unknown> = {},
): ShipmentVerification {
  log.info('delivery.claim_verification', { vendorId, provider, blocked: code, ...extra })
  return { outcome: 'blocked', code, message: SHIPMENT_BLOCK_MESSAGES[code] }
}
