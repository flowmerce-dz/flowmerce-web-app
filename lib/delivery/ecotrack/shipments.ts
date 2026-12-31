// lib/delivery/ecotrack/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez une société Ecotrack, normalisé pour
// lib/delivery/claim-verification.ts, et suivi par interrogation pour
// lib/delivery/parcel-polling.ts. Serveur uniquement.
//
// Vérification :
//   1. N° de suivi transmis avec la réclamation (`tracking_number`) : la
//      commande est lue (GET get/orders?tracking=) et sa `reference` doit être
//      EXACTEMENT le n° de commande de la réclamation ; sinon, ou commande
//      absente (archivée) : not_found. Puis comme en 2, à partir de la commande.
//      Une erreur de lecture ne conserve jamais le n° fourni comme colis.
//   2. Sinon, aucun filtre `reference` n'est documenté : parcours de
//      GET get/orders (40 par page), ECOTRACK_SEARCH_MAX_PAGES pages au plus,
//      sur la fenêtre `start_date` / `end_date` : date de commande de la
//      réclamation − 3 / + 7 jours si elle est connue, sinon les 90 derniers
//      jours. Correspondance EXACTE de `reference` avec le n° de commande. Zéro :
//      not_found ; plusieurs : multiple (PARCEL_NOT_FOUND dans les deux cas).
//      Commande trouvée : son historique est lu (get/tracking/info) pour la
//      date de livraison. Commandes archivées : exclues de get/orders (doc) ;
//      hors de la fenêtre, la commande est introuvable. Pages restées non lues
//      sans correspondance : `incomplete`, donc UNVERIFIED (absence non prouvée).
//   3. Retourné : statut `retour_*`.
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

import { trackingLookupError } from '@/lib/delivery/errors'
import type { OriginalShipment, OriginalShipmentLookup, ParcelHistoryEntry, ParcelStatus, TrackedShipmentLookup } from '@/lib/delivery/types'
import {
  EcotrackError,
  getOrderByTracking,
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

/**
 * 1. N° de suivi transmis par la boutique : la commande est lue
 * (get/orders?tracking=) et doit porter EXACTEMENT le n° de commande de la
 * réclamation. Sinon not_found : une boutique ne peut pas désigner le colis
 * d'une autre commande (livré, lui) pour passer le contrôle de livraison.
 */
async function byTracking(
  auth:     EcotrackAuth,
  orderId:  string,
  tracking: string,
  signal:   AbortSignal | undefined,
  found:    { order: EcotrackOrder | null },
): Promise<OriginalShipmentLookup> {
  let order: EcotrackOrder | null
  try {
    order = await getOrderByTracking(auth, tracking, { signal })
  } catch (err) {
    if (err instanceof EcotrackError && err.status === 404) return { status: 'not_found' }
    throw err
  }
  if (!order || order.reference?.trim() !== orderId.trim()) return { status: 'not_found' }
  found.order = order
  return fromOrder(auth, order, signal)
}

/** Résultat d'une recherche par référence, avec indicateur de complétude. */
export interface FindOrdersResult {
  orders:      EcotrackOrder[]
  /** `true` si toutes les pages ont été lues (pas de `hasMore` ou limite non atteinte). */
  complete:    boolean
  /** `true` si la limite maximale de pages a été atteinte alors qu'il restait des pages. */
  truncated:   boolean
}

/**
 * Commandes portant EXACTEMENT ce n° de commande, créées autour de la date de
 * commande si elle est connue, sinon ces 90 derniers jours.
 * Renvoie aussi un indicateur de complétude : si la recherche a été tronquée
 * (limite de pages atteinte avec `hasMore`), `complete` est `false` et
 * `truncated` est `true`. Dans ce cas, l'absence de résultat ne prouve pas
 * que la commande n'existe pas.
 */
export async function findOrdersByReference(
  auth:    EcotrackAuth,
  orderId: string,
  options: { signal?: AbortSignal; now?: Date; orderDate?: Date | null } = {},
): Promise<FindOrdersResult> {
  const range = ecotrackSearchRange(options.orderDate, options.now)
  const wanted = orderId.trim()
  const matches: EcotrackOrder[] = []
  let truncated = false
  for (let page = 1; page <= ECOTRACK_SEARCH_MAX_PAGES; page++) {
    const res = await getOrdersPage(auth, { page, ...range }, options)
    matches.push(...res.orders.filter((o) => o.reference === wanted))
    if (!res.hasMore) break
    if (page === ECOTRACK_SEARCH_MAX_PAGES) {
      truncated = true
    }
  }
  return { orders: matches, complete: !truncated, truncated }
}

/** 2. Parcours de get/orders, puis la commande trouvée (`fromOrder`). */
async function byReference(
  auth:    EcotrackAuth,
  orderId: string,
  signal:  AbortSignal | undefined,
  found:   { order: EcotrackOrder | null },
  orderDate: Date | null | undefined,
): Promise<OriginalShipmentLookup> {
  const result = await findOrdersByReference(auth, orderId, { signal, orderDate })
  if (result.orders.length > 1) return { status: 'multiple', count: result.orders.length }
  if (result.orders.length === 0) {
    // Si la recherche est incomplète, on ne peut pas affirmer "not_found"
    return result.complete
      ? { status: 'not_found' }
      : { status: 'incomplete', code: 'search_truncated', parcel: null }
  }
  const order = found.order = result.orders[0]
  return fromOrder(auth, order, signal)
}

/** Commande d'origine identifiée : retour, livraison (historique), téléphones, produits. */
async function fromOrder(
  auth:   EcotrackAuth,
  order:  EcotrackOrder,
  signal: AbortSignal | undefined,
): Promise<OriginalShipmentLookup> {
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
  const delivery  = deliveryInActivity(activity)
  const delivered = deliveredByStatus || delivery.delivered
  return shipment(order.tracking, {
    ...common,
    // Statut pas encore à jour : un retour déjà visible dans l'historique compte.
    returned:    !delivered && activity.some((a) => isEcotrackReturnStatus(a.status)),
    delivered,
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
      ? await byTracking(auth, orderId, tracking, options.signal, found)
      : await byReference(auth, orderId, options.signal, found, options.orderDate)
  } catch (err) {
    // Seule une commande lue ET rattachée à ce n° de commande est gardée : un
    // n° de suivi fourni mais non vérifié ne devient jamais le colis identifié.
    const parcel = found.order
    return {
      status: 'error',
      code:   err instanceof EcotrackError ? err.code : 'internal',
      parcel: parcel ? { externalParcelId: parcel.tracking, trackingNumber: parcel.tracking } : null,
    }
  }
}

/**
 * Portail de retour sans compte : commande de CE compte lue par son n° de
 * suivi (get/orders?tracking=), sans n° de commande à comparer. Mêmes règles
 * de livraison et de retour que la vérification (`fromOrder`). Absente
 * (archivée ?) ou 404 : not_found. Ne lève pas.
 */
export async function findEcotrackShipmentByTracking(
  auth:    EcotrackAuth,
  raw:     string,
  options: { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  const tracking = cleanTrackingNumber(raw)
  if (!tracking) return { status: 'not_found' }
  try {
    let order: EcotrackOrder | null
    try {
      order = await getOrderByTracking(auth, tracking, { signal: options.signal })
    } catch (err) {
      if (err instanceof EcotrackError && err.status === 404) return { status: 'not_found' }
      throw err
    }
    if (!order) return { status: 'not_found' }
    const lookup = await fromOrder(auth, order, options.signal)
    if (lookup.status !== 'found') return { status: 'error', code: 'internal' }
    return { status: 'found', shipment: { ...lookup.shipment, orderReference: order.reference?.trim() || null } }
  } catch (err) {
    return trackingLookupError(err)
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
