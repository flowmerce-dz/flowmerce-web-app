// lib/delivery/zimou/shipments.ts — Flowmerce
//
// Colis d'origine d'une réclamation chez Zimou Express, normalisé pour
// lib/delivery/claim-verification.ts, et suivi par interrogation pour
// lib/delivery/parcel-polling.ts. Serveur uniquement.
//
// Vérification (best effort) :
//   1. Aucun filtre `order_id` n'est documenté : GET /v3/packages?filter[query]=<n° de commande>
//      (recherche générique), puis seuls les colis dont `order_id` est
//      EXACTEMENT ce numéro sont gardés. Zéro : not_found ; plusieurs, ou des
//      pages non lues (un autre colis de la commande pourrait s'y trouver) :
//      multiple. Les deux donnent PARCEL_NOT_FOUND.
//   2. Statut actuel, dans cet ordre :
//      · refus ou retour (REFUSÉ, RETOUR…, RETOURNEE…) : retourné, même si
//        LIVRÉ figure plus tôt dans l'historique (historique non lu) ;
//      · LIVRÉ (ID 8) : livré, le statut actuel le prouve. Date : entrée
//        LIVRÉ la plus récente de l'historique (`histories[]` inclus, sinon
//        GET /v3/packages/{id}/histories) ; elle sert au délai de la
//        politique de retour. Historique en erreur, illisible ou sans LIVRÉ
//        daté : toujours livré, date inconnue (le délai part alors de la date
//        de commande), la réclamation est créée normalement ;
//      · paiement ou remboursement (119 Remboursé, 120 Paiement En Cours,
//        121 En Remboursement), qui suivent la livraison : livré si LIVRÉ
//        figure dans l'historique (`histories[]` inclus, sinon
//        GET /v3/packages/{id}/histories). Date : celle de cette entrée LIVRÉ
//        (la plus récente). LIVRÉ sans date lisible, historique illisible ou
//        Zimou en erreur : `error`, donc UNVERIFIED ;
//      · tout autre statut : pas encore livré.
//   3. Produit : `name` (texte libre, pas de SKU). Téléphones : NON masqués
//      chez Zimou, comparés à celui de la réclamation (jamais conservés).
//   Zimou injoignable, 429 ou lent : `error`, donc UNVERIFIED.
//
// Portail de retour sans compte (`findZimouShipmentByTracking`) : recherche
// par `filter[tracking_code]`, puis mêmes étapes 2 et 3.
//
// Identifiants : `externalParcelId` = identifiant interne Zimou (`id`), celui
// qu'attendent GET /v3/packages/{id} et /histories ; `trackingNumber` =
// `tracking_code` (ZIM-…), affiché au marchand.

import type { OriginalShipment, OriginalShipmentLookup, ParcelHistoryEntry, ParcelStatus, TrackedShipmentLookup } from '@/lib/delivery/types'
import { trackingLookupError } from '@/lib/delivery/errors'
import {
  getPackage,
  getPackageHistories,
  packageStatusName,
  searchPackages,
  searchPackagesByTrackingCode,
  ZimouError,
  type ZimouAuth,
  type ZimouHistoryEntry,
  type ZimouPackage,
} from './client'
import { parseZimouDate } from './dates'
import { isZimouPostDeliveryStatus, resolveZimouStatus, zimouStatusPhase, type ZimouResolvedStatus } from './states'

/** Pages de résultats lues au plus par recherche (15 colis par page). */
export const ZIMOU_SEARCH_MAX_PAGES = 3

const historyStatus = (e: ZimouHistoryEntry) => resolveZimouStatus(e.status_id, e.status_name)

/** Colis portant EXACTEMENT ce n° de commande, parmi les résultats d'une recherche générique. */
export async function findPackagesByOrderId(
  auth:    ZimouAuth,
  orderId: string,
  options: { signal?: AbortSignal } = {},
): Promise<{ packages: ZimouPackage[]; hasMore: boolean }> {
  const page = await searchPackages(auth, orderId, { signal: options.signal, maxPages: ZIMOU_SEARCH_MAX_PAGES })
  return { packages: page.items.filter((p) => p.order_id === orderId), hasMore: page.hasMore }
}

/**
 * Livraison d'après l'historique : `null` si LIVRÉ n'y figure pas, sinon la
 * date de l'entrée LIVRÉ la plus récente (null si aucune n'est lisible).
 */
function deliveryInHistory(history: readonly ZimouHistoryEntry[]): { at: Date | null } | null {
  const delivered = history.filter((e) => zimouStatusPhase(historyStatus(e).rawStatus) === 'DELIVERED')
  if (delivered.length === 0) return null
  const at = delivered
    .map((e) => parseZimouDate(e.created_at))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0] ?? null
  return { at }
}

/** `histories[]` inclus dans le colis, s'il est renseigné. */
const embeddedHistory = (p: ZimouPackage) => (p.histories && p.histories.length > 0 ? p.histories : null)

/**
 * Livré ou non, et date, d'après le statut actuel puis l'historique. Lève un
 * `ZimouError` seulement après un statut de paiement ou de remboursement, si
 * l'historique ne peut être lu ou si son entrée LIVRÉ n'a pas de date lisible.
 */
async function deliveryOf(
  auth:    ZimouAuth,
  pkg:     ZimouPackage,
  status:  ZimouResolvedStatus,
  options: { signal?: AbortSignal },
): Promise<{ delivered: boolean; deliveredAt: Date | null }> {
  if (status.isReturn === true) return { delivered: false, deliveredAt: null }
  if (zimouStatusPhase(status.rawStatus) === 'DELIVERED') {
    let deliveredAt: Date | null = null
    try {
      const history = embeddedHistory(pkg) ?? await getPackageHistories(auth, pkg.id, options)
      deliveredAt = deliveryInHistory(history)?.at ?? null
    } catch {
      // Date seule en jeu : la livraison reste acquise par le statut actuel.
    }
    return { delivered: true, deliveredAt }
  }
  if (!isZimouPostDeliveryStatus(status.rawStatus)) return { delivered: false, deliveredAt: null }

  const history  = embeddedHistory(pkg) ?? await getPackageHistories(auth, pkg.id, options)
  const delivery = deliveryInHistory(history)
  if (!delivery) return { delivered: false, deliveredAt: null }
  // Livré d'après l'historique seulement : sans date lisible, rien n'est contrôlable.
  if (!delivery.at) throw new ZimouError('unexpected')
  return { delivered: true, deliveredAt: delivery.at }
}

/** Colis Zimou → colis commun (statut, livraison, produit, téléphones). Lève un `ZimouError`. */
async function shipmentOf(auth: ZimouAuth, pkg: ZimouPackage, options: { signal?: AbortSignal }): Promise<OriginalShipment> {
  const status = resolveZimouStatus(pkg.status_id, packageStatusName(pkg))
  const { delivered, deliveredAt } = await deliveryOf(auth, pkg, status, options)
  const phones = [pkg.client_phone, pkg.client_phone2].filter((p): p is string => !!p)
  return {
    externalParcelId: pkg.id,
    trackingNumber:   pkg.tracking_code,
    returned:         status.isReturn === true,
    delivered,
    deliveredAt,
    products:         pkg.name ? [{ productSku: null, productName: pkg.name }] : null,
    productSkus:      false,
    customerPhones:   phones.length > 0 ? phones : null,
  }
}

/** Ne lève pas : une erreur Zimou donne `status: 'error'`. */
export async function findZimouOriginalShipment(
  auth:    ZimouAuth,
  orderId: string,
  options: { signal?: AbortSignal } = {},
): Promise<OriginalShipmentLookup> {
  let found: ZimouPackage | null = null
  try {
    const { packages, hasMore } = await findPackagesByOrderId(auth, orderId, options)
    if (packages.length > 1 || (packages.length === 1 && hasMore)) {
      return { status: 'multiple', count: packages.length }
    }
    if (packages.length === 0) return { status: 'not_found' }

    found = packages[0]
    return { status: 'found', shipment: await shipmentOf(auth, found, options) }
  } catch (err) {
    return {
      status: 'error',
      code:   err instanceof ZimouError ? err.code : 'internal',
      parcel: found ? { externalParcelId: found.id, trackingNumber: found.tracking_code } : null,
    }
  }
}

/**
 * Portail de retour sans compte : colis de CE compte lu par son n° de suivi
 * (`tracking_code`, ZIM-…). GET /v3/packages?filter[tracking_code]=, puis
 * seuls les colis dont `tracking_code` est EXACTEMENT ce n° (casse ignorée)
 * sont gardés. Mêmes règles de livraison que la vérification d'une
 * réclamation. Aucun : not_found, sauf s'il reste des pages non lues
 * (`error`, rien n'est conclu) ; plusieurs : `error`. N° de commande de la
 * boutique : `order_id`. Ne lève pas : une erreur Zimou donne `status: 'error'`.
 */
export async function findZimouShipmentByTracking(
  auth:    ZimouAuth,
  raw:     string,
  options: { signal?: AbortSignal } = {},
): Promise<TrackedShipmentLookup> {
  const tracking = raw.trim()
  if (!tracking) return { status: 'not_found' }
  try {
    const page   = await searchPackagesByTrackingCode(auth, tracking, { signal: options.signal, maxPages: ZIMOU_SEARCH_MAX_PAGES })
    const wanted = tracking.toLowerCase()
    const exact  = page.items.filter((p) => p.tracking_code?.toLowerCase() === wanted)
    if (exact.length === 0) return page.hasMore ? { status: 'error', code: 'unexpected' } : { status: 'not_found' }
    if (exact.length > 1) return { status: 'error', code: 'unexpected' }
    const pkg = exact[0]
    return {
      status:   'found',
      shipment: { ...await shipmentOf(auth, pkg, options), orderReference: pkg.order_id?.trim() || null },
    }
  } catch (err) {
    return trackingLookupError(err)
  }
}

/**
 * Historique d'un colis (GET /v3/packages/{id}/histories), pour le suivi par
 * interrogation. Statut traduit par ID (ID 9 : par nom) ; dates `Y-m-d H:i:s`
 * lues à l'heure d'Alger (fuseau supposé). Entrée sans statut ou sans date
 * lisible écartée. Lève un `ZimouError`.
 */
export async function fetchZimouParcelHistory(
  auth:    ZimouAuth,
  id:      string,
  options: { signal?: AbortSignal } = {},
): Promise<ParcelHistoryEntry[]> {
  const entries = await getPackageHistories(auth, id, options)
  const out: ParcelHistoryEntry[] = []
  for (const e of entries) {
    const { rawStatus, isReturn } = historyStatus(e)
    const occurredAt = parseZimouDate(e.created_at)
    if (!rawStatus || !occurredAt) continue
    out.push({ rawStatus, isReturn, occurredAt })
  }
  return out
}

/**
 * Statut actuel d'un colis : GET /v3/packages/{id}. Date du dernier
 * changement non documentée : null. Lève un `ZimouError`.
 */
export async function fetchZimouParcelStatus(auth: ZimouAuth, id: string): Promise<ParcelStatus> {
  const pkg = await getPackage(auth, id)
  const { rawStatus, isReturn } = resolveZimouStatus(pkg.status_id, packageStatusName(pkg))
  return { rawStatus, isReturn, updatedAt: null }
}
