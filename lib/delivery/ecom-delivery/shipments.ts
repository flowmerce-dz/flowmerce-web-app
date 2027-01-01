// lib/delivery/ecom-delivery/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez E-com Delivery
// (lib/delivery/claim-verification.ts), portail de retour sans compte
// (lib/services/public-return.ts) et suivi par interrogation
// (lib/delivery/parcel-polling.ts). Serveur uniquement.
//
// Vérification :
//   1. N° de suivi connu : colis lu par GET /colis/{tracking}. Inconnu : not_found.
//      Sa référence externe (`id_externe`), si elle est remplie et n'est pas le
//      n° de commande : « non vérifiée », avertissement « Référence
//      différente », jamais un refus. Vide (elle est facultative chez E-com
//      Delivery) : rien à comparer.
//   2. Sans n° de suivi : recherche du n° de commande dans `id_externe`
//      (POST /colis/statuts). Aucun colis : « non vérifiée »
//      (`tracking_missing`) et NON « introuvable », car rien n'oblige le
//      marchand à remplir `id_externe`. Plusieurs colis : celui qui n'a pas
//      échoué s'il est seul, sinon `multiple`.
//   3. Livré = état courant « Livrée », « Encaisser » ou « Recouvert ». Date de
//      livraison = dernière étape « Livrée » du parcours : délai de retour.
//      Livré PUIS échec ou retour d'échange (« BIZ ») : « non vérifiée », à
//      traiter à la main.
//      Pas livré : échec (« Annuler ») → PARCEL_RETURNED, sinon PARCEL_NOT_DELIVERED.
//   4. E-com Delivery injoignable, lent, quota, clé refusée : `error`, donc UNVERIFIED.
//
// Le téléphone du client (en clair) ne sert qu'à la comparaison
// (claim-verification) : jamais conservé ni journalisé.
//
// Identifiants : `externalParcelId` = `trackingNumber` = `tracking` E-com Delivery.

import { trackingLookupError } from '@/lib/delivery/errors'
import type {
  OriginalShipment,
  OriginalShipmentLookup,
  ParcelHistoryEntry,
  ParcelStatus,
  TrackedShipmentLookup,
} from '@/lib/delivery/types'
import {
  cleanEcomTracking,
  EcomError,
  findEcomParcelsByExternalId,
  getEcomHistories,
  getEcomParcel,
  type EcomAuth,
  type EcomParcel,
  type EcomParcelRef,
  type EcomStep,
} from './client'
import { parseEcomDate } from './dates'
import {
  ECOM_DELIVERED_LABEL,
  ECOM_PENDING_STATE,
  ecomCurrentState,
  ecomState,
  isEcomDeleted,
  isEcomExchangeReturn,
  normalizeEcomLabel,
} from './states'

export type EcomDeliveryOutcome =
  | { kind: 'delivered'; at: Date | null }
  /** Livré, puis échec, remise en route ou retour d'échange. */
  | { kind: 'returned_after_delivery' }
  | { kind: 'returned' }
  | { kind: 'not_delivered' }
  /** Colis de retour d'un échange (« BIZ ») : jamais un colis d'origine. */
  | { kind: 'exchange_return' }

/** Dernière étape datée qui change l'état ; à défaut, null. */
function lastState(history: readonly EcomStep[]): string | null {
  let last: { label: string; at: number } | null = null
  for (const step of history) {
    const at = parseEcomDate(step.date)?.getTime()
    if (!step.label || at === undefined || !ecomState(step.label)) continue
    if (!last || at >= last.at) last = { label: step.label, at }
  }
  return last?.label ?? null
}

/** Livraison d'après l'état courant et le parcours. */
export function ecomDelivery(parcel: Pick<EcomParcel, 'situation' | 'logistic' | 'history'>): EcomDeliveryOutcome {
  const deliveries = parcel.history.filter((s) => normalizeEcomLabel(s.label) === ECOM_DELIVERED_LABEL)
  const phase = ecomState(ecomCurrentState(parcel) ?? lastState(parcel.history))?.phase
  const wasDelivered = deliveries.length > 0 || phase === 'DELIVERED'

  if ([parcel.situation, parcel.logistic, ...parcel.history.map((s) => s.label)].some(isEcomExchangeReturn)) {
    return wasDelivered ? { kind: 'returned_after_delivery' } : { kind: 'exchange_return' }
  }
  if (phase === 'DELIVERED') {
    const dates = deliveries.map((s) => parseEcomDate(s.date)?.getTime()).filter((t): t is number => t !== undefined)
    return { kind: 'delivered', at: dates.length > 0 ? new Date(Math.max(...dates)) : null }
  }
  if (wasDelivered) return { kind: 'returned_after_delivery' }
  return phase === 'FAILED' ? { kind: 'returned' } : { kind: 'not_delivered' }
}

function shipmentOf(parcel: EcomParcel, kind: EcomDeliveryOutcome['kind'], deliveredAt: Date | null): OriginalShipment {
  return {
    externalParcelId: parcel.tracking,
    trackingNumber:   parcel.tracking,
    returned:         kind === 'returned' || kind === 'returned_after_delivery',
    delivered:        kind === 'delivered',
    deliveredAt,
    // `article` : texte libre, un seul article par colis, sans SKU.
    products:         parcel.article ? [{ productSku: null, productName: parcel.article.slice(0, 255) }] : null,
    productSkus:      false,
    customerPhones:   parcel.phone ? [parcel.phone] : null,
  }
}

/** Même n° de commande : « # » de tête et casse ignorés. */
const sameReference = (a: string, b: string): boolean => {
  const norm = (s: string) => s.trim().replace(/^#/, '').toLowerCase()
  return norm(a) === norm(b)
}

/** Colis à retenir parmi ceux d'une même référence ; null : impossible de choisir. */
function pickOrderParcel(refs: readonly EcomParcelRef[]): EcomParcelRef | null {
  if (refs.length === 1) return refs[0]
  const active = refs.filter((r) => ecomState(ecomCurrentState(r))?.phase !== 'FAILED')
  return active.length === 1 ? active[0] : null
}

/** Ne lève pas : une erreur E-com Delivery donne `status: 'error'`. */
export async function findEcomOriginalShipment(
  auth:    EcomAuth,
  orderId: string,
  options: { signal?: AbortSignal; trackingNumber?: string | null } = {},
): Promise<OriginalShipmentLookup> {
  const { signal } = options
  let tracking = cleanEcomTracking(options.trackingNumber)
  // Colis déjà identifié chez le transporteur, pour une erreur qui suivrait.
  let known: { externalParcelId: string; trackingNumber: string } | null = null
  let parcel: EcomParcel | null
  try {
    const byOrder = !tracking
    if (byOrder) {
      const refs = (await findEcomParcelsByExternalId(auth, orderId, { signal }))
        .filter((r) => ![r.situation, r.logistic].some((l) => isEcomExchangeReturn(l) || isEcomDeleted(l)))
      if (refs.length === 0) return { status: 'unverified', reason: 'tracking_missing', parcel: null, customerPhones: null }
      const picked = pickOrderParcel(refs)
      if (!picked) return { status: 'multiple', count: refs.length }
      tracking = picked.tracking
      known = { externalParcelId: tracking, trackingNumber: tracking }
    }
    parcel = await getEcomParcel(auth, tracking!, { signal })
  } catch (err) {
    return { status: 'error', code: err instanceof EcomError ? err.code : 'internal', parcel: known }
  }
  if (!parcel) return { status: 'not_found' }

  const delivery = ecomDelivery(parcel)
  if (delivery.kind === 'exchange_return') return { status: 'not_found' }

  const ids = { externalParcelId: parcel.tracking, trackingNumber: parcel.tracking }
  const customerPhones = parcel.phone ? [parcel.phone] : null
  if (parcel.externalId && !sameReference(parcel.externalId, orderId)) {
    return { status: 'unverified', reason: 'reference_mismatch', parcel: ids, customerPhones }
  }
  if (delivery.kind === 'returned_after_delivery') {
    return { status: 'unverified', reason: 'returned_after_delivery', parcel: ids, customerPhones }
  }
  return {
    status:   'found',
    shipment: shipmentOf(parcel, delivery.kind, delivery.kind === 'delivered' ? delivery.at : null),
  }
}

/**
 * Portail de retour sans compte : colis de CE compte lu par son n° de suivi,
 * sans n° de commande à comparer : `id_externe` est renvoyée comme n° de
 * commande. Livré puis retourné : traité comme retourné (le portail ne
 * l'accepte pas, le client passe par la boutique). Ne lève pas.
 */
export async function findEcomShipmentByTracking(
  auth:    EcomAuth,
  raw:     string,
  options: { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  const tracking = cleanEcomTracking(raw)
  if (!tracking) return { status: 'not_found' }
  let parcel: EcomParcel | null
  try {
    parcel = await getEcomParcel(auth, tracking, options)
  } catch (err) {
    return trackingLookupError(err)
  }
  if (!parcel) return { status: 'not_found' }
  const delivery = ecomDelivery(parcel)
  if (delivery.kind === 'exchange_return') return { status: 'not_found' }
  return {
    status:   'found',
    shipment: {
      ...shipmentOf(parcel, delivery.kind, delivery.kind === 'delivered' ? delivery.at : null),
      orderReference: parcel.externalId,
    },
  }
}

// ── Suivi par interrogation ──────────────────────────────────────────────────

/**
 * Parcours → historique commun. Étape sans date lisible écartée. Libellé
 * inconnu ou sans information : conservé (`keepState`), sans changer l'état.
 *
 * « En Préparation » est la première étape du parcours. La doc ne dit pas si un
 * colis créé déjà confirmé la porte aussi : elle est gardée dans l'historique
 * sans devenir l'état courant, déjà connu depuis la création (`initialState`).
 */
export function ecomHistoryEntries(history: readonly EcomStep[]): ParcelHistoryEntry[] {
  const out: ParcelHistoryEntry[] = []
  for (const step of history) {
    const occurredAt = parseEcomDate(step.date)
    if (!step.label || !occurredAt) continue
    const state = ecomState(step.label)
    out.push(state && normalizeEcomLabel(step.label) !== normalizeEcomLabel(ECOM_PENDING_STATE)
      ? { rawStatus: step.label, isReturn: state.isReturn, occurredAt }
      : { rawStatus: step.label, isReturn: null, occurredAt, keepState: true })
  }
  return out
}

/** Historiques de `ECOM_HISTORY_BATCH` colis au plus, en un appel. Colis inconnu : absent. Lève. */
export async function fetchEcomParcelHistories(
  auth:      EcomAuth,
  trackings: readonly string[],
  options:   { signal?: AbortSignal } = {},
): Promise<Map<string, ParcelHistoryEntry[]>> {
  const histories = await getEcomHistories(auth, trackings, options)
  return new Map([...histories].map(([tracking, steps]) => [tracking, ecomHistoryEntries(steps)]))
}

/** Historique d'un colis. Inconnu : vide. Lève. */
export async function fetchEcomParcelHistory(
  auth:     EcomAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<ParcelHistoryEntry[]> {
  return (await fetchEcomParcelHistories(auth, [tracking], options)).get(tracking) ?? []
}

/** Statut actuel d'un colis (GET /colis/{tracking}). Inconnu : vide. Lève. */
export async function fetchEcomParcelStatus(auth: EcomAuth, tracking: string): Promise<ParcelStatus> {
  const parcel = await getEcomParcel(auth, tracking)
  if (!parcel) return { rawStatus: null, isReturn: null, updatedAt: null }
  const rawStatus = ecomCurrentState(parcel) ?? lastState(parcel.history) ?? parcel.situation
  const dates = parcel.history.map((s) => parseEcomDate(s.date)?.getTime()).filter((t): t is number => t !== undefined)
  return {
    rawStatus,
    isReturn:  ecomState(rawStatus)?.isReturn ?? null,
    updatedAt: dates.length > 0 ? new Date(Math.max(...dates)) : null,
  }
}
