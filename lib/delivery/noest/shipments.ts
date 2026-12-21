// lib/delivery/noest/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez NOEST (lib/delivery/claim-verification.ts)
// et suivi par interrogation (lib/delivery/parcel-polling.ts). Serveur uniquement.
//
// NOEST n'a ni recherche par référence, ni liste de colis (doc §3.4) : seul
// le n° de suivi permet de lire un colis.
//
// Vérification :
//   1. Sans n° de suivi (boutique qui ne le transmet pas, page hébergée) :
//      aucun appel, réclamation « non vérifiée », traitement manuel.
//   2. Colis lu par POST get/trackings/info. Absent : not_found.
//   3. `reference` différente du n° de commande : « non vérifiée » avec
//      l'avertissement « Référence différente », jamais un refus automatique.
//   4. Livré = événement `livre` ou `livred` dans `activity`, même suivi d'un
//      versement. Date de livraison = `date` de cet événement (heure d'Alger) :
//      délai de la politique de retour. Livré PUIS un événement de retour :
//      « non vérifiée », à traiter à la main.
//      Pas livré : retour visible → PARCEL_RETURNED, sinon PARCEL_NOT_DELIVERED.
//   5. NOEST injoignable, lent, quota : `error`, donc UNVERIFIED.
//
// Téléphones (`phone`, `phone_2`, en clair chez NOEST) : comparés à celui de
// la réclamation après normalisation (claim-verification), jamais conservés
// ni journalisés.
//
// Identifiants : `externalParcelId` = `trackingNumber` = `tracking` NOEST.

import { trackingLookupError } from '@/lib/delivery/errors'
import type { OriginalShipmentLookup, ParcelHistoryEntry, ParcelStatus, TrackedShipmentLookup } from '@/lib/delivery/types'
import { getTrackingsInfo, isNoestTrackingsNotFound, NoestError, type NoestActivity, type NoestAuth, type NoestTrackingInfo } from './client'
import { parseNoestDate } from './dates'
import { isNoestReturnEvent, NOEST_DELIVERED_EVENTS, noestStateEvent, normalizeNoestEvent } from './states'

/** N° de suivi utilisable : texte court sans espace ni caractère de contrôle. */
export function cleanNoestTracking(raw: string | null | undefined): string | null {
  const v = raw?.trim()
  if (!v || v.length > 64 || !/^[A-Za-z0-9._-]+$/.test(v)) return null
  return v
}

export type NoestDeliveryOutcome =
  | { kind: 'delivered'; at: Date | null }
  /** Livré, puis un événement de retour (ou ordre indéterminable). */
  | { kind: 'returned_after_delivery' }
  | { kind: 'returned' }
  | { kind: 'not_delivered' }

/** Livraison d'après l'historique. */
export function noestDelivery(activity: readonly NoestActivity[]): NoestDeliveryOutcome {
  const keyOf = (a: NoestActivity) => normalizeNoestEvent(a.key)
  const deliveries = activity.filter((a) => NOEST_DELIVERED_EVENTS.has(keyOf(a)))
  const returns    = activity.filter((a) => isNoestReturnEvent(a.key))
  if (deliveries.length === 0) return returns.length > 0 ? { kind: 'returned' } : { kind: 'not_delivered' }

  const dated = deliveries.map((a) => parseNoestDate(a.date)).filter((d): d is Date => d !== null)
  const at = dated.sort((a, b) => b.getTime() - a.getTime())[0] ?? null
  // Un retour après la livraison ; date illisible d'un côté ou de l'autre : ambigu.
  const after = returns.some((r) => {
    const d = parseNoestDate(r.date)
    return !d || !at || d.getTime() > at.getTime()
  })
  return after ? { kind: 'returned_after_delivery' } : { kind: 'delivered', at }
}

/** Ne lève pas : une erreur NOEST donne `status: 'error'`. */
export async function findNoestOriginalShipment(
  auth:    NoestAuth,
  orderId: string,
  options: { signal?: AbortSignal; trackingNumber?: string | null } = {},
): Promise<OriginalShipmentLookup> {
  const tracking = cleanNoestTracking(options.trackingNumber)
  if (!tracking) return { status: 'unverified', reason: 'tracking_missing', parcel: null, customerPhones: null }

  let info: NoestTrackingInfo | undefined
  try {
    info = (await getTrackingsInfo(auth, [tracking], { signal: options.signal })).get(tracking)
  } catch (err) {
    // Rien n'a été lu : le n° fourni n'est jamais retenu comme colis.
    return { status: 'error', code: err instanceof NoestError ? err.code : 'internal', parcel: null }
  }
  if (!info) return { status: 'not_found' }

  const parcel = { externalParcelId: tracking, trackingNumber: tracking }
  const phones = [info.phone, info.phone2].filter((p): p is string => !!p)
  const customerPhones = phones.length > 0 ? phones : null

  if (info.reference?.trim() !== orderId.trim()) {
    return { status: 'unverified', reason: 'reference_mismatch', parcel, customerPhones }
  }

  const common = {
    externalParcelId: tracking,
    trackingNumber:   tracking,
    // `produit` : texte libre (« plusieurs séparés par virgule »), sans SKU.
    products:         info.produit ? [{ productSku: null, productName: info.produit.slice(0, 255) }] : null,
    productSkus:      false,
    customerPhones,
  }
  const delivery = noestDelivery(info.activity)
  switch (delivery.kind) {
    case 'returned_after_delivery':
      return { status: 'unverified', reason: 'returned_after_delivery', parcel, customerPhones }
    case 'delivered':
      return { status: 'found', shipment: { ...common, returned: false, delivered: true, deliveredAt: delivery.at } }
    case 'returned':
      return { status: 'found', shipment: { ...common, returned: true, delivered: false, deliveredAt: null } }
    case 'not_delivered':
      return { status: 'found', shipment: { ...common, returned: false, delivered: false, deliveredAt: null } }
  }
}

/**
 * Portail de retour sans compte : colis de CE compte lu par son n° de suivi
 * (POST get/trackings/info), sans n° de commande à comparer : `reference` est
 * renvoyée comme n° de commande. Livré puis retourné : traité comme retourné
 * (le portail ne l'accepte pas, le client passe par la boutique). Ne lève pas.
 */
export async function findNoestShipmentByTracking(
  auth:    NoestAuth,
  raw:     string,
  options: { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  const tracking = cleanNoestTracking(raw)
  if (!tracking) return { status: 'not_found' }

  let info: NoestTrackingInfo | undefined
  try {
    info = (await getTrackingsInfo(auth, [tracking], { signal: options.signal })).get(tracking)
  } catch (err) {
    // 404 « Trackings non trouvés » : n° inconnu de ce compte. Tout autre
    // échec (autre 404, 5xx, 429, réseau, token) reste une erreur.
    if (isNoestTrackingsNotFound(err)) return { status: 'not_found' }
    return trackingLookupError(err)
  }
  if (!info) return { status: 'not_found' }

  const phones   = [info.phone, info.phone2].filter((p): p is string => !!p)
  const common = {
    externalParcelId: tracking,
    trackingNumber:   tracking,
    products:         info.produit ? [{ productSku: null, productName: info.produit.slice(0, 255) }] : null,
    productSkus:      false,
    customerPhones:   phones.length > 0 ? phones : null,
    orderReference:   info.reference?.trim() || null,
  }
  const delivery = noestDelivery(info.activity)
  switch (delivery.kind) {
    case 'delivered':
      return { status: 'found', shipment: { ...common, returned: false, delivered: true, deliveredAt: delivery.at } }
    case 'returned':
    case 'returned_after_delivery':
      return { status: 'found', shipment: { ...common, returned: true, delivered: false, deliveredAt: null } }
    case 'not_delivered':
      return { status: 'found', shipment: { ...common, returned: false, delivered: false, deliveredAt: null } }
  }
}

// ── Suivi par interrogation ──────────────────────────────────────────────────

/**
 * Activités → historique commun. Entrée sans date lisible écartée. Événement
 * inconnu ou ambigu : conservé (`keepState`), sans changer l'état du colis.
 * Sans `event_key` : son libellé, conservé de même.
 */
export function noestActivityToHistory(activity: readonly NoestActivity[]): ParcelHistoryEntry[] {
  const out: ParcelHistoryEntry[] = []
  for (const a of activity) {
    const occurredAt = parseNoestDate(a.date)
    const raw = a.key?.trim() || a.label?.trim()
    if (!raw || !occurredAt) continue
    const state = a.key ? noestStateEvent(a.key) : undefined
    out.push(state
      ? { rawStatus: normalizeNoestEvent(raw), isReturn: state.isReturn, occurredAt }
      : { rawStatus: a.key ? normalizeNoestEvent(raw) : raw, isReturn: null, occurredAt, keepState: true })
  }
  return out
}

/** Historiques de `NOEST_TRACKINGS_BATCH` colis au plus, en un appel. Colis inconnu : absent. Lève. */
export async function fetchNoestParcelHistories(
  auth:      NoestAuth,
  trackings: readonly string[],
  options:   { signal?: AbortSignal } = {},
): Promise<Map<string, ParcelHistoryEntry[]>> {
  const infos = await getTrackingsInfo(auth, trackings, options)
  return new Map([...infos].map(([t, info]) => [t, noestActivityToHistory(info.activity)]))
}

/** Historique d'un colis. Inconnu : vide. Lève. */
export async function fetchNoestParcelHistory(
  auth:     NoestAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<ParcelHistoryEntry[]> {
  return (await fetchNoestParcelHistories(auth, [tracking], options)).get(tracking) ?? []
}

/** Statut actuel : dernier événement qui change l'état. Lève. */
export async function fetchNoestParcelStatus(auth: NoestAuth, tracking: string): Promise<ParcelStatus> {
  const last = (await fetchNoestParcelHistory(auth, tracking))
    .filter((e) => !e.keepState)
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0]
  return last
    ? { rawStatus: last.rawStatus, isReturn: last.isReturn, updatedAt: last.occurredAt }
    : { rawStatus: null, isReturn: null, updatedAt: null }
}
