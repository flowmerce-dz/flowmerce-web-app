// lib/delivery/mdm/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez MDM Express
// (lib/delivery/claim-verification.ts), portail de retour sans compte
// (lib/services/public-return.ts) et suivi par interrogation
// (lib/delivery/parcel-polling.ts). Serveur uniquement.
//
// Vérification :
//   1. Sans n° de suivi : aucun appel, réclamation « non vérifiée »
//      (`tracking_missing`), traitement manuel, comme NOEST.
//   2. Colis lu par GET /api/v2/shipping/parcels/{trackingId}. Inconnu (404),
//      d'un autre type que `delivery` (ex. un `REF-…`) ou d'une autre
//      boutique que celle connectée : not_found.
//   3. Livré = statut COURANT `delivered`, `delivered-partially`, `refunded`
//      ou `refunded-partially` (un remboursement créé fait passer le colis
//      d'origine en `refunded-partially`, vu sur un compte réel).
//   4. Date de livraison = PREMIÈRE entrée `delivered` ou
//      `delivered-partially` de l'historique : une annulation de
//      remboursement ajoute une NOUVELLE entrée `delivered` (vu sur un compte
//      réel), qui ne doit pas relancer le délai de retour.
//   5. Pas livré : en retour → PARCEL_RETURNED, sinon PARCEL_NOT_DELIVERED.
//   6. MDM injoignable, lent, quota, clé refusée : `error`, donc UNVERIFIED.
//
// MDM n'a pas de champ pour le n° de commande de la boutique : aucune
// comparaison de référence (`orderReference: null`), jamais de
// `reference_mismatch`. Le téléphone du client (en clair, `(+213)XXXXXXXXX`)
// sert de contrôle (claim-verification), jamais conservé ni journalisé.
//
// Produits : ID MDM (`PRD-…`) et nom. L'ID MDM n'est PAS le SKU de la
// boutique (`productSkus: false` : rapprochement par le nom). Il est porté par
// `productSku` pour que le produit rapproché soit retrouvé à l'opération.
//
// Identifiants : `externalParcelId` = `trackingNumber` = `trackingId` MDM.

import { trackingLookupError } from '@/lib/delivery/errors'
import type {
  OriginalShipment,
  OriginalShipmentLookup,
  ParcelHistoryEntry,
  ParcelStatus,
  TrackedShipmentLookup,
} from '@/lib/delivery/types'
import { cleanMdmId, getMdmParcel, MdmError, type MdmAuth, type MdmParcel } from './client'
import {
  MDM_ARCHIVED_STATUS,
  MDM_DELIVERED_STATUSES,
  MDM_DELIVERY_EVENTS,
  MDM_RETURN_STATUSES,
  MDM_SETTLED_STATUSES,
  mdmStatusInfo,
  normalizeMdmStatus,
} from './states'

/** Seul type de colis accepté comme colis d'origine (hors `classic`, `refund`, `exchange`). */
export const MDM_ORIGIN_TYPE = 'delivery'

/** Colis de la boutique connectée, de type livraison. */
export function isMdmOriginParcel(parcel: MdmParcel, auth: MdmAuth): boolean {
  return parcel.type === MDM_ORIGIN_TYPE && parcel.storeId === auth.storeId
}

/** Première livraison de l'historique (date de livraison). null : aucune entrée datée. */
export function mdmFirstDeliveryAt(parcel: MdmParcel): Date | null {
  const dates = parcel.history
    .filter((h) => MDM_DELIVERY_EVENTS.has(h.status) && h.at !== null)
    .map((h) => h.at!.getTime())
  return dates.length > 0 ? new Date(Math.min(...dates)) : null
}

function shipmentOf(parcel: MdmParcel): OriginalShipment {
  const status   = normalizeMdmStatus(parcel.status)
  const delivered = MDM_DELIVERED_STATUSES.has(status)
  const phones   = [parcel.client.phone, parcel.client.phone2].filter((p): p is string => !!p)
  return {
    externalParcelId: parcel.trackingId,
    trackingNumber:   parcel.trackingId,
    returned:         !delivered && MDM_RETURN_STATUSES.has(status),
    delivered,
    deliveredAt:      delivered ? mdmFirstDeliveryAt(parcel) : null,
    products:         parcel.products.map((p) => ({ productSku: p.trackingId, productName: p.name?.slice(0, 255) ?? null })),
    productSkus:      false,
    customerPhones:   phones.length > 0 ? phones : null,
  }
}

/** Ne lève pas : une erreur MDM donne `status: 'error'`. */
export async function findMdmOriginalShipment(
  auth:    MdmAuth,
  _orderId: string,
  options: { signal?: AbortSignal; trackingNumber?: string | null } = {},
): Promise<OriginalShipmentLookup> {
  const tracking = cleanMdmId(options.trackingNumber)
  if (!tracking) return { status: 'unverified', reason: 'tracking_missing', parcel: null, customerPhones: null }

  let parcel: MdmParcel | null
  try {
    parcel = await getMdmParcel(auth, tracking, { signal: options.signal })
  } catch (err) {
    // Rien n'a été lu : le n° fourni n'est jamais retenu comme colis.
    return { status: 'error', code: err instanceof MdmError ? err.code : 'internal', parcel: null }
  }
  if (!parcel || !isMdmOriginParcel(parcel, auth)) return { status: 'not_found' }
  return { status: 'found', shipment: shipmentOf(parcel) }
}

/** Portail de retour sans compte : colis de CETTE boutique lu par son n° de suivi. Ne lève pas. */
export async function findMdmShipmentByTracking(
  auth:    MdmAuth,
  raw:     string,
  options: { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  const tracking = cleanMdmId(raw)
  if (!tracking) return { status: 'not_found' }
  let parcel: MdmParcel | null
  try {
    parcel = await getMdmParcel(auth, tracking, { signal: options.signal })
  } catch (err) {
    return trackingLookupError(err)
  }
  if (!parcel || !isMdmOriginParcel(parcel, auth)) return { status: 'not_found' }
  // Aucun n° de commande de la boutique chez MDM : le portail retombe sur le n° de suivi.
  return { status: 'found', shipment: { ...shipmentOf(parcel), orderReference: null } }
}

// ── Suivi par interrogation ──────────────────────────────────────────────────

/**
 * Historique MDM → historique commun. Entrée sans date lisible écartée.
 * Statut inconnu : conservé (`keepState`), sans changer l'état. Colis archivé
 * avant d'être arrivé au bout : entrée `archived` (annulé), datée de la
 * dernière modification connue.
 */
export function mdmParcelToHistory(parcel: MdmParcel): ParcelHistoryEntry[] {
  const out: ParcelHistoryEntry[] = []
  for (const h of parcel.history) {
    if (!h.at) continue
    const info = mdmStatusInfo(h.status)
    out.push(info
      ? { rawStatus: h.status, isReturn: info.isReturn, occurredAt: h.at }
      : { rawStatus: h.status, isReturn: null, occurredAt: h.at, keepState: true })
  }
  const status = normalizeMdmStatus(parcel.status)
  if (parcel.archived && !MDM_SETTLED_STATUSES.has(status)) {
    const candidates = [parcel.updatedAt, parcel.statusDate, ...out.map((e) => e.occurredAt)]
      .filter((d): d is Date => d !== null)
      .map((d) => d.getTime())
    if (candidates.length > 0) {
      out.push({ rawStatus: MDM_ARCHIVED_STATUS, isReturn: null, occurredAt: new Date(Math.max(...candidates)) })
    }
  }
  return out
}

/** Historique d'un colis. Inconnu : vide. Lève. */
export async function fetchMdmParcelHistory(
  auth:     MdmAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<ParcelHistoryEntry[]> {
  const parcel = await getMdmParcel(auth, tracking, options)
  return parcel ? mdmParcelToHistory(parcel) : []
}

/** Statut actuel : dernière entrée qui change l'état. Lève. */
export async function fetchMdmParcelStatus(auth: MdmAuth, tracking: string): Promise<ParcelStatus> {
  const last = (await fetchMdmParcelHistory(auth, tracking))
    .filter((e) => !e.keepState)
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0]
  return last
    ? { rawStatus: last.rawStatus, isReturn: last.isReturn, updatedAt: last.occurredAt }
    : { rawStatus: null, isReturn: null, updatedAt: null }
}
