// lib/delivery/ecotrack/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez une société Ecotrack, normalisé pour
// lib/delivery/claim-verification.ts, et suivi par interrogation pour
// lib/delivery/parcel-polling.ts. Serveur uniquement.
//
// Vérification :
//   1. N° de suivi transmis avec la réclamation (`tracking_number`) : lecture
//      directe, GET get/tracking/info?tracking=. Réponse sans aucun champ
//      documenté, ou 404 : not_found.
//   2. Sinon, aucun filtre `reference` n'est documenté : parcours de
//      GET get/orders (40 par page), ECOTRACK_SEARCH_MAX_PAGES pages au plus,
//      sur la fenêtre `start_date` / `end_date` : date de commande de la
//      réclamation − 3 / + 7 jours si elle est connue, sinon les 90 derniers
//      jours. Correspondance EXACTE de `reference` avec le n° de commande. Zéro :
//      not_found ; plusieurs : multiple (PARCEL_NOT_FOUND dans les deux cas).
//      Commande trouvée : son historique est lu (get/tracking/info) pour la
//      date de livraison. Commandes archivées : exclues de get/orders (doc) ;
//      au-delà des pages lues ou de la fenêtre, la commande est introuvable.
//   3. Retourné : statut `retour_*` ; par n° de suivi (pas de statut), une
//      activité de retour sans livraison.
//      Livré : activité `livred` dans l'historique, ou statut
//      livre_non_encaisse / encaisse_non_paye / paiements_prets /
//      paye_et_archive. Date de livraison : celle de l'activité `livred` la
//      plus récente (délai de la politique de retour) ; null si absente.
//   4. Ecotrack injoignable, lent, 429 ou quota local atteint : `error`, donc
//      UNVERIFIED. Rien n'est jamais déduit d'une erreur.
//
// Données client : NON masquées par Ecotrack (doc §4). Téléphones comparés à
// celui de la réclamation, jamais conservés ni journalisés.
//
// Identifiants : `externalParcelId` = `trackingNumber` = `tracking` Ecotrack
// (seul identifiant d'un colis dans l'API).

import type { OriginalShipment, OriginalShipmentLookup, ParcelHistoryEntry, ParcelStatus } from '@/lib/delivery/types'
import {
  EcotrackError,
  getOrdersPage,
  getTrackingInfo,
  getTrackingsInfo,
  type EcotrackActivity,
  type EcotrackAuth,
  type EcotrackOrder,
} from './client'
import { algiersDay, parseEcotrackActivityDate } from './dates'
import {
  ECOTRACK_DELIVERED_ACTIVITY,
  isEcotrackDeliveredStatus,
  isEcotrackReturnStatus,
  normalizeEcotrackState,
} from './states'

/** Pages de get/orders lues au plus par recherche (40 commandes par page). */
export const ECOTRACK_SEARCH_MAX_PAGES = 10
/** Fenêtre de recherche : commandes créées ces 90 derniers jours (défaut de l'API). */
export const ECOTRACK_SEARCH_DAYS = 90
/**
 * Date de commande connue : get/orders filtré sur les commandes créées entre
 * la date de commande − 3 jours et + 7 jours (`start_date`, `end_date`,
 * jours d'Alger). Même limite de pages.
 */
export const ECOTRACK_ORDER_WINDOW = { before: 3, after: 7 } as const

/** Fenêtre de get/orders : autour de la date de commande, sinon les 90 derniers jours. */
export function ecotrackSearchRange(orderDate: Date | null | undefined, now: Date = new Date()): { startDate: string; endDate: string } {
  if (orderDate && !Number.isNaN(orderDate.getTime())) {
    return {
      startDate: algiersDay(orderDate, -ECOTRACK_ORDER_WINDOW.before),
      endDate:   algiersDay(orderDate, ECOTRACK_ORDER_WINDOW.after),
    }
  }
  return { startDate: algiersDay(now, -ECOTRACK_SEARCH_DAYS), endDate: algiersDay(now) }
}

/** N° de suivi utilisable : texte court sans espace ni caractère de contrôle. */
export function cleanTrackingNumber(raw: string | null | undefined): string | null {
  const v = raw?.trim()
  if (!v || v.length > 64 || !/^[A-Za-z0-9._-]+$/.test(v)) return null
  return v
}

/** Produit(s) de la commande : texte libre seulement (forme de `products` non documentée). */
export function orderProductsText(order: Pick<EcotrackOrder, 'products'>): string | null {
  const p = order.products
  return typeof p === 'string' && p.trim() !== '' ? p.trim().slice(0, 255) : null
}

/** Livraison d'après l'historique : date de l'activité `livred` la plus récente. */
function deliveryInActivity(activity: readonly EcotrackActivity[]): { delivered: boolean; at: Date | null } {
  const livred = activity.filter((a) => normalizeEcotrackState(a.status) === ECOTRACK_DELIVERED_ACTIVITY)
  if (livred.length === 0) return { delivered: activity.some((a) => isEcotrackDeliveredStatus(a.status)), at: null }
  const at = livred
    .map((a) => parseEcotrackActivityDate(a.date, a.time))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0] ?? null
  return { delivered: true, at }
}

function shipment(
  tracking: string,
  fields:   Pick<OriginalShipment, 'returned' | 'delivered' | 'deliveredAt' | 'products' | 'customerPhones'>,
): OriginalShipmentLookup {
  return {
    status: 'found',
    shipment: { externalParcelId: tracking, trackingNumber: tracking, productSkus: false, ...fields },
  }
}

/** 1. Lecture directe par n° de suivi. */
async function byTracking(auth: EcotrackAuth, tracking: string, signal?: AbortSignal): Promise<OriginalShipmentLookup> {
  let info
  try {
    info = await getTrackingInfo(auth, tracking, { signal })
  } catch (err) {
    if (err instanceof EcotrackError && err.status === 404) return { status: 'not_found' }
    throw err
  }
  if (!info.known) return { status: 'not_found' }
  const delivery = deliveryInActivity(info.activity)
  const returned = !delivery.delivered && info.activity.some((a) => isEcotrackReturnStatus(a.status))
  return shipment(tracking, {
    returned,
    delivered:      delivery.delivered,
    deliveredAt:    delivery.at,
    // get/tracking/info ne renvoie ni produit ni téléphone : rien à comparer.
    products:       null,
    customerPhones: null,
  })
}

/**
 * Commandes portant EXACTEMENT ce n° de commande, créées autour de la date de
 * commande si elle est connue, sinon ces 90 derniers jours.
 */
export async function findOrdersByReference(
  auth:    EcotrackAuth,
  orderId: string,
  options: { signal?: AbortSignal; now?: Date; orderDate?: Date | null } = {},
): Promise<EcotrackOrder[]> {
  const range = ecotrackSearchRange(options.orderDate, options.now)
  const wanted = orderId.trim()
  const matches: EcotrackOrder[] = []
  for (let page = 1; page <= ECOTRACK_SEARCH_MAX_PAGES; page++) {
    const res = await getOrdersPage(auth, { page, ...range }, options)
    matches.push(...res.orders.filter((o) => o.reference === wanted))
    if (!res.hasMore) break
  }
  return matches
}

/** 2. Parcours de get/orders puis historique de la commande trouvée. */
async function byReference(
  auth:    EcotrackAuth,
  orderId: string,
  signal:  AbortSignal | undefined,
  found:   { order: EcotrackOrder | null },
  orderDate: Date | null | undefined,
): Promise<OriginalShipmentLookup> {
  const orders = await findOrdersByReference(auth, orderId, { signal, orderDate })
  if (orders.length > 1) return { status: 'multiple', count: orders.length }
  if (orders.length === 0) return { status: 'not_found' }
  const order = found.order = orders[0]

  const phones = [order.phone, order.phone_2].filter((p): p is string => !!p)
  const products = orderProductsText(order)
  const common = {
    products:       products ? [{ productSku: null, productName: products }] : null,
    customerPhones: phones.length > 0 ? phones : null,
  }

  if (isEcotrackReturnStatus(order.status)) {
    return shipment(order.tracking, { ...common, returned: true, delivered: false, deliveredAt: null })
  }

  const deliveredByStatus = isEcotrackDeliveredStatus(order.status)
  let activity: EcotrackActivity[]
  try {
    activity = (await getTrackingInfo(auth, order.tracking, { signal })).activity
  } catch (err) {
    // Livré d'après le statut : seule la date manque. Sinon, l'historique
    // aurait pu prouver la livraison : rien n'est conclu.
    if (!deliveredByStatus) throw err
    return shipment(order.tracking, { ...common, returned: false, delivered: true, deliveredAt: null })
  }
  const delivery = deliveryInActivity(activity)
  return shipment(order.tracking, {
    ...common,
    returned:    false,
    delivered:   deliveredByStatus || delivery.delivered,
    deliveredAt: delivery.at,
  })
}

/** Ne lève pas : une erreur Ecotrack donne `status: 'error'`. */
export async function findEcotrackOriginalShipment(
  auth:    EcotrackAuth,
  orderId: string,
  options: { signal?: AbortSignal; trackingNumber?: string | null; orderDate?: Date | null } = {},
): Promise<OriginalShipmentLookup> {
  const tracking = cleanTrackingNumber(options.trackingNumber)
  const found: { order: EcotrackOrder | null } = { order: null }
  try {
    return tracking
      ? await byTracking(auth, tracking, options.signal)
      : await byReference(auth, orderId, options.signal, found, options.orderDate)
  } catch (err) {
    const parcel = found.order ?? (tracking ? { tracking } : null)
    return {
      status: 'error',
      code:   err instanceof EcotrackError ? err.code : 'internal',
      parcel: parcel ? { externalParcelId: parcel.tracking, trackingNumber: parcel.tracking } : null,
    }
  }
}

// ── Suivi par interrogation ──────────────────────────────────────────────────

/** Activités → historique commun. Entrée sans état ou sans date lisible écartée. */
export function activityToHistory(activity: readonly EcotrackActivity[]): ParcelHistoryEntry[] {
  const out: ParcelHistoryEntry[] = []
  for (const a of activity) {
    const occurredAt = parseEcotrackActivityDate(a.date, a.time)
    if (!a.status || !occurredAt) continue
    out.push({ rawStatus: a.status, isReturn: isEcotrackReturnStatus(a.status), occurredAt })
  }
  return out
}

/** Historique d'un colis (get/tracking/info). Lève. */
export async function fetchEcotrackParcelHistory(
  auth:     EcotrackAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<ParcelHistoryEntry[]> {
  return activityToHistory((await getTrackingInfo(auth, tracking, options)).activity)
}

/** Historiques de 100 colis au plus en un appel (get/trackings/info). Lève. */
export async function fetchEcotrackParcelHistories(
  auth:      EcotrackAuth,
  trackings: readonly string[],
  options:   { signal?: AbortSignal } = {},
): Promise<Map<string, ParcelHistoryEntry[]>> {
  const raw = await getTrackingsInfo(auth, trackings, options)
  return new Map([...raw].map(([t, activity]) => [t, activityToHistory(activity)]))
}

/** Statut actuel : dernière activité datée de l'historique. Lève. */
export async function fetchEcotrackParcelStatus(auth: EcotrackAuth, tracking: string): Promise<ParcelStatus> {
  const history = await fetchEcotrackParcelHistory(auth, tracking)
  const last = history.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0]
  return last
    ? { rawStatus: last.rawStatus, isReturn: last.isReturn, updatedAt: last.occurredAt }
    : { rawStatus: null, isReturn: null, updatedAt: null }
}
