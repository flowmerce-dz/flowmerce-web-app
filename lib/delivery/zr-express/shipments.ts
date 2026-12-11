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
// Données personnelles : les téléphones renvoyés par ZR ne sortent d'ici que
// pour la comparaison ; ils ne sont ni conservés, ni journalisés.

import type { OriginalShipmentLookup, ParcelStatus } from '@/lib/delivery/types'
import { findParcelByExternalId, getParcel, ZrExpressError, type ZrAuth, type ZrParcelSummary } from './client'
import { parseZrDate } from './dates'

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

    const parcel      = await getParcel(auth, summary.id, options)
    const deliveredAt = parseZrDate(parcel.deliveredAt)
    const phones      = parcel.customer?.phone
    return {
      status: 'found',
      shipment: {
        externalParcelId: parcel.id,
        trackingNumber:   parcel.trackingNumber ?? summary.trackingNumber,
        returned:         !!(parseZrDate(parcel.returnedAt) || parseZrDate(parcel.markedAsReturnAt)),
        delivered:        deliveredAt !== null,
        deliveredAt,
        products:         parcel.orderedProducts.map((p) => ({ productSku: p.productSku, productName: p.productName })),
        productSkus:      true,
        customerPhones:   [phones?.number1 ?? null, phones?.number2 ?? null, phones?.number3 ?? null],
      },
    }
  } catch (err) {
    return {
      status: 'error',
      code:   err instanceof ZrExpressError ? err.code : 'internal',
      parcel: summary ? { externalParcelId: summary.id, trackingNumber: summary.trackingNumber } : null,
    }
  }
}

/** État actuel d'un colis : GET /parcels/{id}. Lève un `ZrExpressError`. */
export async function fetchZrParcelStatus(auth: Required<ZrAuth>, parcelId: string): Promise<ParcelStatus> {
  const parcel = await getParcel(auth, parcelId)
  return { rawStatus: parcel.state?.name ?? null, isReturn: parcel.isReturn, updatedAt: null }
}
