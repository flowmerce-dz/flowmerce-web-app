// lib/delivery/maystro/shipments.ts — Flowmerce
//
// Commande d'origine d'une réclamation chez Maystro Delivery
// (lib/delivery/claim-verification.ts), portail de retour sans compte
// (lib/services/public-return.ts) et suivi par interrogation
// (lib/delivery/parcel-polling.ts). Serveur uniquement.
//
// Vérification :
//   1. N° de suivi connu : commande qui porte exactement ce `display_id`.
//      Aucune : not_found. Sa référence (`external_id`), si elle est remplie et
//      n'est pas le n° de commande : « non vérifiée », avertissement
//      « Référence différente », jamais un refus.
//   2. Sans n° de suivi : commandes dont `external_id` est le n° de commande
//      (avec ou sans « # »). Aucune : « non vérifiée » (`tracking_missing`) et
//      NON « introuvable », car rien n'oblige le marchand à remplir
//      `external_id`. Plusieurs : celle qui n'a pas échoué si elle est seule,
//      sinon `multiple`.
//   3. Livrée = statut 41. Date de livraison = dernier passage à 41 dans le
//      parcours, sinon `delivered_at`. Livrée PUIS annulée ou revenue : « non
//      vérifiée », à traiter à la main. Annulée ou revenue sans livraison →
//      PARCEL_RETURNED ; autre statut connu → PARCEL_NOT_DELIVERED. Statut
//      inconnu : rien n'est conclu, donc UNVERIFIED.
//   4. Liste non lue jusqu'au bout sans commande trouvée : `incomplete`.
//   5. Maystro injoignable, lent, quota, clé refusée, autorisation manquante :
//      `error`, donc UNVERIFIED.
//
// Un remboursement Maystro (`is_refund`) n'est jamais une commande d'origine.
//
// Le téléphone du client (en clair) ne sert qu'à la comparaison
// (claim-verification) : jamais conservé ni journalisé.
//
// Identifiants : `externalParcelId` = `id` (UUID, demandé par tous les
// endpoints) ; `trackingNumber` = `display_id`. `productSku` porte l'identifiant
// Maystro du produit, pour le retrouver à l'opération ; ce n'est pas le SKU de
// la boutique (`productSkus: false` : rapprochement par le nom).

import { trackingLookupError } from '@/lib/delivery/errors'
import type {
  OriginalShipment,
  OriginalShipmentLookup,
  ParcelHistoryEntry,
  ParcelStatus,
  TrackedShipmentLookup,
} from '@/lib/delivery/types'
import {
  cleanMaystroTracking,
  getMaystroHistory,
  getMaystroOrder,
  MaystroError,
  searchMaystroOrders,
  type MaystroAuth,
  type MaystroOrder,
  type MaystroSearch,
  type MaystroStep,
} from './client'
import { parseMaystroDate } from './dates'
import { MAYSTRO_STATUS, maystroDelivery, maystroStates, type MaystroDelivery } from './states'

interface DatedStep {
  status: number
  at:     Date
}

/** Étapes datées, de la plus ancienne à la plus récente. Sans statut ou sans date lisible : écartée. */
function datedSteps(history: readonly MaystroStep[]): DatedStep[] {
  return history
    .flatMap((s) => {
      const at = parseMaystroDate(s.date)
      return s.status !== null && at ? [{ status: s.status, at }] : []
    })
    // Maystro donne le plus récent d'abord : à date égale, son ordre est inversé.
    .reverse()
    .sort((a, b) => a.at.getTime() - b.at.getTime())
}

/** Statuts du parcours, du plus ancien au plus récent. */
export const maystroPath = (history: readonly MaystroStep[]): number[] => datedSteps(history).map((s) => s.status)

/** Même n° de commande : « # » de tête et casse ignorés. */
const sameReference = (a: string | null, b: string): boolean => {
  const norm = (s: string) => s.trim().replace(/^#/, '').toLowerCase()
  return !!a && norm(a) === norm(b)
}

/** N° de commande tel quel, puis avec ou sans « # » : le filtre de Maystro peut être exact. */
function referenceVariants(orderId: string): string[] {
  const id = orderId.trim()
  if (!id) return []
  return [id, id.startsWith('#') ? id.slice(1) : `#${id}`].filter(Boolean)
}

async function searchByReference(auth: MaystroAuth, orderId: string, signal?: AbortSignal): Promise<MaystroSearch> {
  let complete = true
  for (const value of referenceVariants(orderId)) {
    const found = await searchMaystroOrders(
      auth, value, (o) => !o.isRefund && sameReference(o.externalId, orderId), { signal },
    )
    if (found.orders.length > 0) return found
    complete &&= found.complete
  }
  return { orders: [], complete }
}

const searchByTracking = (auth: MaystroAuth, tracking: string, signal?: AbortSignal): Promise<MaystroSearch> =>
  searchMaystroOrders(auth, tracking, (o) => !o.isRefund && o.displayId?.toUpperCase() === tracking, { signal })

/** Commande à retenir parmi celles d'une même référence ; null : impossible de choisir. */
function pickOrder(orders: readonly MaystroOrder[]): MaystroOrder | null {
  if (orders.length === 1) return orders[0]
  const active = orders.filter((o) => maystroDelivery(o.status, []) !== 'returned')
  return active.length === 1 ? active[0] : null
}

/** Détail et parcours d'une commande ; null : inconnue. Lève. */
async function readOrder(
  auth:   MaystroAuth,
  id:     string,
  signal: AbortSignal | undefined,
): Promise<{ order: MaystroOrder; steps: DatedStep[]; delivery: MaystroDelivery } | null> {
  const [order, history] = await Promise.all([getMaystroOrder(auth, id, { signal }), getMaystroHistory(auth, id, { signal })])
  if (!order || order.isRefund) return null
  const steps = datedSteps(history)
  return { order, steps, delivery: maystroDelivery(order.status, steps.map((s) => s.status)) }
}

const phonesOf = (o: MaystroOrder): string[] | null => {
  const phones = [o.phone, o.phone2].filter((p): p is string => !!p)
  return phones.length > 0 ? phones : null
}

const idsOf = (o: MaystroOrder) => ({ externalParcelId: o.id, trackingNumber: o.displayId })

function shipmentOf({ order, steps, delivery }: NonNullable<Awaited<ReturnType<typeof readOrder>>>): OriginalShipment {
  const delivered = delivery === 'delivered'
  // Commande d'échange : les produits REPRIS ne sont pas ceux que le client a reçus.
  const products = order.products.filter((p) => !p.takenBack)
  return {
    ...idsOf(order),
    returned:       delivery === 'returned' || delivery === 'returned_after_delivery',
    delivered,
    deliveredAt:    delivered
      ? steps.findLast((s) => s.status === MAYSTRO_STATUS.DELIVERED)?.at ?? parseMaystroDate(order.deliveredAt)
      : null,
    products:       products.length > 0
      ? products.map((p) => ({ productSku: p.productId, productName: p.description?.slice(0, 255) ?? null }))
      : null,
    productSkus:    false,
    customerPhones: phonesOf(order),
  }
}

/** Ne lève pas : une erreur Maystro donne `status: 'error'`. */
export async function findMaystroOriginalShipment(
  auth:    MaystroAuth,
  orderId: string,
  options: { signal?: AbortSignal; trackingNumber?: string | null } = {},
): Promise<OriginalShipmentLookup> {
  const { signal } = options
  const tracking = cleanMaystroTracking(options.trackingNumber)
  // Commande déjà identifiée, pour une erreur qui suivrait.
  let known: { externalParcelId: string; trackingNumber: string | null } | null = null
  let read: Awaited<ReturnType<typeof readOrder>>
  try {
    const found = tracking ? await searchByTracking(auth, tracking, signal) : await searchByReference(auth, orderId, signal)
    if (found.orders.length === 0) {
      if (!found.complete) return { status: 'incomplete', code: 'search_truncated', parcel: null }
      return tracking
        ? { status: 'not_found' }
        : { status: 'unverified', reason: 'tracking_missing', parcel: null, customerPhones: null }
    }
    const picked = pickOrder(found.orders)
    if (!picked) return { status: 'multiple', count: found.orders.length }
    known = idsOf(picked)
    read  = await readOrder(auth, picked.id, signal)
  } catch (err) {
    return { status: 'error', code: err instanceof MaystroError ? err.code : 'internal', parcel: known }
  }
  if (!read) return { status: 'not_found' }

  const { order, delivery } = read
  const ids = idsOf(order)
  const customerPhones = phonesOf(order)
  if (order.externalId && !sameReference(order.externalId, orderId)) {
    return { status: 'unverified', reason: 'reference_mismatch', parcel: ids, customerPhones }
  }
  if (delivery === 'returned_after_delivery') {
    return { status: 'unverified', reason: 'returned_after_delivery', parcel: ids, customerPhones }
  }
  if (delivery === 'unknown') return { status: 'error', code: 'unexpected', parcel: ids }
  return { status: 'found', shipment: shipmentOf(read) }
}

/**
 * Portail de retour sans compte : commande de CE compte lue par son n° de
 * suivi ; `external_id` est renvoyée comme n° de commande. Livrée puis
 * retournée : traitée comme retournée (le portail ne l'accepte pas, le client
 * passe par la boutique). Ne lève pas.
 */
export async function findMaystroShipmentByTracking(
  auth:    MaystroAuth,
  raw:     string,
  options: { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  const tracking = cleanMaystroTracking(raw)
  if (!tracking) return { status: 'not_found' }
  let read: Awaited<ReturnType<typeof readOrder>> = null
  try {
    const { orders, complete } = await searchByTracking(auth, tracking, options.signal)
    if (orders.length > 0) read = await readOrder(auth, orders[0].id, options.signal)
    else if (!complete) return { status: 'error', code: 'search_incomplete' }
  } catch (err) {
    return trackingLookupError(err)
  }
  if (!read) return { status: 'not_found' }
  if (read.delivery === 'unknown') return { status: 'error', code: 'unexpected' }
  return { status: 'found', shipment: { ...shipmentOf(read), orderReference: read.order.externalId } }
}

// ── Suivi par interrogation ──────────────────────────────────────────────────

/** Parcours → historique commun (`maystroStates`). */
export function maystroHistoryEntries(history: readonly MaystroStep[]): ParcelHistoryEntry[] {
  const steps = datedSteps(history)
  return maystroStates(steps.map((s) => s.status)).map(({ rawStatus, isReturn, keepState }, i) => ({
    rawStatus,
    isReturn,
    occurredAt: steps[i].at,
    ...(keepState ? { keepState } : {}),
  }))
}

/** Historique d'un colis. Inconnu : vide. Lève. */
export async function fetchMaystroParcelHistory(
  auth:    MaystroAuth,
  id:      string,
  options: { signal?: AbortSignal } = {},
): Promise<ParcelHistoryEntry[]> {
  return maystroHistoryEntries(await getMaystroHistory(auth, id, options))
}

/** Statut actuel d'un colis, d'après son parcours. Inconnu : vide. Lève. */
export async function fetchMaystroParcelStatus(auth: MaystroAuth, id: string): Promise<ParcelStatus> {
  const last = (await fetchMaystroParcelHistory(auth, id)).findLast((e) => !e.keepState)
  return last
    ? { rawStatus: last.rawStatus, isReturn: last.isReturn, updatedAt: last.occurredAt }
    : { rawStatus: null, isReturn: null, updatedAt: null }
}
