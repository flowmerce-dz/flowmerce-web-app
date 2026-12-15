// lib/delivery/yalidine/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez Yalidine, normalisé pour
// lib/delivery/claim-verification.ts. Serveur uniquement.
//
//   1. GET /parcels?order_id= : seuls les colis normaux de CE n° de commande
//      comptent (colis annexes d'échange exclus : `is_exchange`). Zéro :
//      not_found ; plusieurs (ou d'autres pages) : multiple.
//   2. Livré : `last_status` = « Livré ». Date de livraison : celle du statut
//      « Livré » dans GET /histories/:tracking (la plus récente), à défaut
//      `date_last_status`. Retourné : statut d'échec ou de retour.
//   3. Produits : `product_list` (texte libre, pas de SKU) ; téléphones :
//      MASQUÉS par Yalidine, donc non fournis (aucune comparaison).

import { trackingLookupError } from '@/lib/delivery/errors'
import type { OriginalShipmentLookup, ParcelHistoryEntry, ParcelStatus, TrackedShipmentLookup } from '@/lib/delivery/types'
import { findParcelsByOrderId, getParcel, getParcelHistory, YalidineError, type YalidineAuth, type YalidineParcel } from './client'
import { parseYalidineDate } from './dates'
import { isYalidineReturnStatus, yalidineStatusPhase } from './states'

const isDelivered = (status: string | null | undefined) => yalidineStatusPhase(status) === 'DELIVERED'

/** Date du statut « Livré » le plus récent de l'historique ; null s'il n'y figure pas. Lève. */
async function deliveryDate(auth: YalidineAuth, tracking: string, options: { signal?: AbortSignal }): Promise<Date | null> {
  const history = await getParcelHistory(auth, tracking, options)
  return history
    .filter((h) => isDelivered(h.status))
    .map((h) => parseYalidineDate(h.date_status))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0] ?? null
}

/** Ne lève pas : une erreur Yalidine donne `status: 'error'`. */
export async function findYalidineOriginalShipment(
  auth:    YalidineAuth,
  orderId: string,
  options: { signal?: AbortSignal } = {},
): Promise<OriginalShipmentLookup> {
  let tracking: string | null = null
  try {
    const page     = await findParcelsByOrderId(auth, orderId, options)
    const outbound = page.items.filter((p) =>
      p.order_id === orderId && p.is_exchange !== true && p.parcel_sub_type !== 'exchange')
    // D'autres pages : des colis non lus pourraient être d'autres envois de la commande.
    if (outbound.length > 1 || page.hasMore) {
      return { status: 'multiple', count: outbound.length }
    }
    if (outbound.length === 0) return { status: 'not_found' }

    const parcel = outbound[0]
    tracking = parcel.tracking
    const delivered   = isDelivered(parcel.last_status)
    const deliveredAt = delivered
      ? await deliveryDate(auth, parcel.tracking, options) ?? parseYalidineDate(parcel.date_last_status)
      : null

    return {
      status: 'found',
      shipment: {
        externalParcelId: parcel.tracking,
        trackingNumber:   parcel.tracking,
        returned:         isYalidineReturnStatus(parcel.last_status),
        delivered,
        deliveredAt,
        products:         parcel.product_list ? [{ productSku: null, productName: parcel.product_list }] : null,
        productSkus:      false,
        customerPhones:   null,
      },
    }
  } catch (err) {
    return {
      status: 'error',
      code:   err instanceof YalidineError ? err.code : 'internal',
      parcel: tracking ? { externalParcelId: tracking, trackingNumber: tracking } : null,
    }
  }
}

/**
 * Portail de retour sans compte : colis de CE compte lu par son n° de suivi
 * (GET /parcels/:tracking). Inconnu (404) ou colis annexe d'échange :
 * not_found. Mêmes règles de livraison et de retour que
 * `findYalidineOriginalShipment` ; téléphones masqués par Yalidine, donc non
 * fournis. Ne lève pas : une erreur Yalidine donne `status: 'error'`.
 */
export async function findYalidineShipmentByTracking(
  auth:     YalidineAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  try {
    let parcel: YalidineParcel
    try {
      parcel = await getParcel(auth, tracking, options)
    } catch (err) {
      if (err instanceof YalidineError && err.status === 404) return { status: 'not_found' }
      throw err
    }
    if (parcel.tracking.toLowerCase() !== tracking.toLowerCase()
      || parcel.is_exchange === true || parcel.parcel_sub_type === 'exchange') {
      return { status: 'not_found' }
    }

    const delivered   = isDelivered(parcel.last_status)
    const deliveredAt = delivered
      ? await deliveryDate(auth, parcel.tracking, options) ?? parseYalidineDate(parcel.date_last_status)
      : null
    return {
      status: 'found',
      shipment: {
        externalParcelId: parcel.tracking,
        trackingNumber:   parcel.tracking,
        returned:         isYalidineReturnStatus(parcel.last_status),
        delivered,
        deliveredAt,
        products:         parcel.product_list ? [{ productSku: null, productName: parcel.product_list }] : null,
        productSkus:      false,
        customerPhones:   null,
        orderReference:   parcel.order_id,
      },
    }
  } catch (err) {
    return trackingLookupError(err)
  }
}

/**
 * Historique d'un colis (GET /histories/:tracking), pour le suivi sans webhook.
 * Dates lues à l'heure d'Alger ; une entrée sans statut ou sans date lisible
 * est écartée. Lève un `YalidineError`.
 */
export async function fetchYalidineParcelHistory(
  auth:     YalidineAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<ParcelHistoryEntry[]> {
  const entries = await getParcelHistory(auth, tracking, options)
  const out: ParcelHistoryEntry[] = []
  for (const e of entries) {
    const occurredAt = parseYalidineDate(e.date_status)
    if (!e.status || !occurredAt) continue
    out.push({ rawStatus: e.status, isReturn: isYalidineReturnStatus(e.status), occurredAt })
  }
  return out
}

/** Statut actuel d'un colis : GET /parcels/:tracking. Lève un `YalidineError`. */
export async function fetchYalidineParcelStatus(auth: YalidineAuth, tracking: string): Promise<ParcelStatus> {
  const parcel = await getParcel(auth, tracking)
  return {
    rawStatus: parcel.last_status,
    isReturn:  parcel.last_status ? isYalidineReturnStatus(parcel.last_status) : null,
    updatedAt: parseYalidineDate(parcel.date_last_status),
  }
}
