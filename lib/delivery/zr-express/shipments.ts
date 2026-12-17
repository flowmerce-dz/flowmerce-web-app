// lib/delivery/zr-express/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez ZR Express, normalisé pour
// lib/delivery/claim-verification.ts. Serveur uniquement.
//
//   1. POST /parcels/search sur `externalId = orderId`. Seuls les envois
//      normaux comptent (type « standard », hors retour). Zéro : not_found ;
//      plusieurs : multiple.
//   2. GET /parcels/{id}, pour les produits commandés et les dates.
//   3. Retourné : `returnedAt` ou `markedAsReturnAt` lisible. Livré :
//      `deliveredAt` lisible.
//
// Portail de retour sans compte (`findZrShipmentByTracking`) : même chose,
// mais l'étape 1 cherche sur `trackingNumber`.
//
// Données personnelles : les téléphones renvoyés par ZR ne sortent d'ici que
// pour la comparaison ; ils ne sont ni conservés, ni journalisés.

import type { OriginalShipment, OriginalShipmentLookup, ParcelStatus, TrackedShipmentLookup } from '@/lib/delivery/types'
import { trackingLookupError } from '@/lib/delivery/errors'
import {
  findParcelByExternalId,
  getParcel,
  isOutboundParcel,
  searchParcelsByTrackingNumber,
  ZrExpressError,
  type ZrAuth,
  type ZrParcel,
  type ZrParcelSummary,
} from './client'
import { parseZrDate } from './dates'

/** Colis ZR détaillé → colis commun. Retourné : `returnedAt` ou `markedAsReturnAt` lisible. */
function shipmentOf(parcel: ZrParcel, summary: ZrParcelSummary): OriginalShipment {
  const deliveredAt = parseZrDate(parcel.deliveredAt)
  const phones      = parcel.customer?.phone
  return {
    externalParcelId: parcel.id,
    trackingNumber:   parcel.trackingNumber ?? summary.trackingNumber,
    returned:         !!(parseZrDate(parcel.returnedAt) || parseZrDate(parcel.markedAsReturnAt)),
    delivered:        deliveredAt !== null,
    deliveredAt,
    products:         parcel.orderedProducts.map((p) => ({ productSku: p.productSku, productName: p.productName })),
    productSkus:      true,
    customerPhones:   [phones?.number1 ?? null, phones?.number2 ?? null, phones?.number3 ?? null],
  }
}

/** Ne lève pas : une erreur ZR donne `status: 'error'`. */
export async function findZrOriginalShipment(
  auth:    Required<ZrAuth>,
  orderId: string,
  options: { signal?: AbortSignal } = {},
): Promise<OriginalShipmentLookup> {
  let summary: ZrParcelSummary | null = null
  try {
    const found = await findParcelByExternalId(auth, orderId, options)
    if (found.status === 'not_found') return { status: 'not_found' }
    if (found.status === 'ambiguous') return { status: 'multiple', count: found.count }
    summary = found.parcel

    const parcel = await getParcel(auth, summary.id, options)
    return { status: 'found', shipment: shipmentOf(parcel, summary) }
  } catch (err) {
    return {
      status: 'error',
      code:   err instanceof ZrExpressError ? err.code : 'internal',
      parcel: summary ? { externalParcelId: summary.id, trackingNumber: summary.trackingNumber } : null,
    }
  }
}

/**
 * Portail de retour sans compte : colis de CE compte lu par son n° de suivi
 * (POST /parcels/search sur `trackingNumber`, puis GET /parcels/{id}). Seul un
 * envoi normal vers le client compte : colis retour ou d'échange, not_found.
 * Plusieurs envois sous ce n° : erreur (rien n'est conclu). N° de commande de
 * la boutique : `externalId`. Ne lève pas : une erreur ZR donne `status: 'error'`.
 */
export async function findZrShipmentByTracking(
  auth:     Required<ZrAuth>,
  raw:      string,
  options:  { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  const tracking = raw.trim()
  if (!tracking) return { status: 'not_found' }
  try {
    const outbound = (await searchParcelsByTrackingNumber(auth, tracking, options)).filter(isOutboundParcel)
    if (outbound.length === 0) return { status: 'not_found' }
    if (outbound.length > 1) return { status: 'error', code: 'unexpected' }
    const summary = outbound[0]
    const parcel  = await getParcel(auth, summary.id, options)
    return {
      status:   'found',
      shipment: { ...shipmentOf(parcel, summary), orderReference: parcel.externalId?.trim() || summary.externalId?.trim() || null },
    }
  } catch (err) {
    return trackingLookupError(err)
  }
}

/** État actuel d'un colis : GET /parcels/{id}. Lève un `ZrExpressError`. */
export async function fetchZrParcelStatus(auth: Required<ZrAuth>, parcelId: string): Promise<ParcelStatus> {
  const parcel = await getParcel(auth, parcelId)
  return { rawStatus: parcel.state?.name ?? null, isReturn: parcel.isReturn, updatedAt: null }
}
