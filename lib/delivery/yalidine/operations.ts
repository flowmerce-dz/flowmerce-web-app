// lib/delivery/yalidine/operations.ts — Flowmerce
//
// Opérations logistiques chez Yalidine, pour lib/delivery/operations.ts.
// Serveur uniquement.
//
//   Exchange → EXCHANGE        POST /parcels en point relais, has_exchange = true :
//                              le client retire le nouveau produit au centre et
//                              y laisse `product_to_collect` (l'ancien produit)
//   Repair   → REPAIR_RESEND   POST /parcels en point relais, has_exchange = false
//   Remboursement et réparation étape 1 : étapes manuelles du marchand
//   (adapter.manualSteps), jamais d'appel ici.
//
// Point relais (stop desk) UNIQUEMENT : centre, wilaya et commune viennent du
// colis d'origine, qui doit donc avoir été livré en point relais.
//
// Destinataire : nom, prénom et téléphone viennent de la réclamation Flowmerce
// (préremplis, vérifiables par le marchand dans la fenêtre de confirmation).
// Ceux du colis d'origine sont MASQUÉS par Yalidine : jamais repris. L'adresse,
// exigée par Yalidine même en point relais, est celle du centre.
//
// `order_id` du nouveau colis : celui d'origine suivi de -ECH ou -REN. Une
// nouvelle tentative réutilise le même : si un premier envoi a abouti malgré
// une erreur, Yalidine refuse le doublon au lieu de créer un second colis.
//
// Colis retour d'un échange : Yalidine crée un colis annexe (`is_exchange`) que
// sa réponse de création ne renvoie pas. Il est cherché au mieux (filtre non
// documenté) ; introuvable, l'opération est suivie sur le colis principal
// (adapter.exchangeReturnOptional).

import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import type {
  CreatedOperation,
  CreatedParcel,
  OperationInput,
  OperationPreview,
  OperationTarget,
} from '@/lib/delivery/types'
import {
  createParcel,
  findExchangeParcels,
  getCenter,
  getParcel,
  listCommunes,
  listWilayas,
  YalidineError,
  type YalidineAuth,
  type YalidineParcel,
  type YalidineParcelInput,
  type YalidinePlace,
} from './client'

/** Message affichable pour une erreur Yalidine (jamais le token). */
export function yalidineErrorMessage(err: unknown, phase: 'read' | 'create'): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof YalidineError)) return 'Une erreur est survenue. Réessayez.'
  switch (err.code) {
    case 'unauthorized': return 'Identifiants Yalidine refusés. Reconnectez Yalidine dans Intégration livraison.'
    case 'rate_limited': return 'Quota de requêtes Yalidine atteint. Réessayez dans une minute.'
    case 'unreachable':  return 'Yalidine est injoignable. Réessayez.'
    case 'timeout':
      return phase === 'create'
        ? 'Yalidine n’a pas répondu à temps. Le colis a peut-être été créé : vérifiez dans votre espace Yalidine avant de réessayer.'
        : 'Yalidine n’a pas répondu à temps. Réessayez.'
    case 'unexpected':
      if (err.detail) return `Yalidine a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `Yalidine a refusé la demande (HTTP ${err.status}).`
      return 'Réponse inattendue de Yalidine. Réessayez.'
  }
}

const STOPDESK_ONLY =
  'Chez Yalidine, Flowmerce ne crée ce colis qu’en point relais (stop desk), et le colis d’origine a été livré à domicile. Créez-le depuis votre espace Yalidine.'

/** Centre du colis d'origine ; lève si le colis n'a pas été livré en point relais. */
function stopdeskOf(parcel: YalidineParcel): number {
  if (parcel.is_stopdesk !== true) throw new OperationInputError(STOPDESK_ONLY)
  if (parcel.stopdesk_id === null) throw new OperationInputError('Point relais du colis d’origine inconnu chez Yalidine.')
  return parcel.stopdesk_id
}

const automatic = (type: DeliveryOperationType): type is 'EXCHANGE' | 'REPAIR_RESEND' =>
  type === 'EXCHANGE' || type === 'REPAIR_RESEND'

/**
 * Fenêtre de confirmation : relit le colis. Nom et téléphone à vérifier ;
 * l'adresse n'est pas demandée (celle du point relais). N'écrit rien.
 */
export async function previewYalidineOperation(
  auth:    YalidineAuth,
  type:    DeliveryOperationType,
  target:  OperationTarget,
): Promise<OperationPreview> {
  if (!automatic(type)) throw new OperationInputError('Cette opération n’est pas disponible chez Yalidine.')
  const parcel   = await getParcel(auth, target.externalParcelId)
  stopdeskOf(parcel)
  const products = parcel.product_list ? [{ productId: parcel.tracking, name: parcel.product_list, sku: null }] : []
  return {
    products,
    preselectedProductId: products[0]?.productId ?? null,
    estimatedFees:        null,
    recipientRequired:    true,
    recipientAddress:     false,
  }
}

/** Téléphone algérien normalisé (0XXXXXXXXX), ou null s'il n'en est pas un. */
export function normalizeAlgerianPhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, '')
  if (digits.startsWith('00213')) digits = `0${digits.slice(5)}`
  else if (digits.startsWith('213')) digits = `0${digits.slice(3)}`
  return /^0[5-7]\d{8}$/.test(digits) || /^0[2-4]\d{7}$/.test(digits) ? digits : null
}

const positive = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0

async function placeName(
  name:   string | null,
  id:     number | null,
  load:   () => Promise<YalidinePlace[]>,
): Promise<string | null> {
  if (name) return name
  if (id === null) return null
  return (await load()).find((p) => p.id === id)?.name ?? null
}

/** Noms de wilayas et de commune exigés à la création, depuis le colis d'origine. */
async function placeNames(auth: YalidineAuth, parcel: YalidineParcel) {
  let wilayas: Promise<YalidinePlace[]> | null = null
  const loadWilayas = () => (wilayas ??= listWilayas(auth))
  const from    = await placeName(parcel.from_wilaya_name, parcel.from_wilaya_id, loadWilayas)
  const wilaya  = await placeName(parcel.to_wilaya_name, parcel.to_wilaya_id, loadWilayas)
  const commune = await placeName(parcel.to_commune_name, parcel.to_commune_id, () =>
    parcel.to_wilaya_id !== null ? listCommunes(auth, parcel.to_wilaya_id) : Promise.resolve([]))
  if (!from || !wilaya || !commune) {
    throw new OperationInputError('Wilaya ou commune du colis d’origine introuvable chez Yalidine.')
  }
  return { from, wilaya, commune }
}

/**
 * Adresse exigée par Yalidine à la création, même en point relais : celle du
 * centre (GET /centers/:id). À confirmer en test réel : champ `address` de la
 * réponse, et acceptation par Yalidine d'une adresse de centre pour un stop desk.
 */
async function centerAddress(auth: YalidineAuth, centerId: number): Promise<string> {
  const center  = await getCenter(auth, centerId)
  const address = center.address ?? center.name
  if (!address) throw new OperationInputError('Adresse du point relais introuvable chez Yalidine.')
  return address.slice(0, 255)
}

/** Relit le colis d'origine et construit le colis à créer, sans rien créer. */
export async function buildYalidineOperation(
  auth:  YalidineAuth,
  type:  DeliveryOperationType,
  input: OperationInput,
): Promise<YalidineParcelInput> {
  if (!automatic(type)) throw new OperationInputError('Cette opération n’est pas disponible chez Yalidine.')

  const r = input.recipient
  if (!r || !r.firstName || !r.lastName || !r.phone) {
    throw new OperationInputError('Renseignez le prénom, le nom et le téléphone du destinataire.')
  }
  const phone = normalizeAlgerianPhone(r.phone)
  if (!phone) throw new OperationInputError('Téléphone du destinataire invalide.')

  const parcel     = await getParcel(auth, input.externalParcelId)
  const stopdeskId = stopdeskOf(parcel)
  if (!parcel.product_list) throw new OperationInputError('Produit du colis d’origine inconnu chez Yalidine.')
  const { length, width, height, weight } = parcel
  if (!positive(length) || !positive(width) || !positive(height) || !positive(weight)) {
    throw new OperationInputError('Dimensions ou poids du colis d’origine inconnus chez Yalidine.')
  }
  const declared = input.flowmercePrice ?? parcel.declared_value
  if (declared === null || !Number.isFinite(declared) || declared < 0) {
    throw new OperationInputError('Valeur déclarée du produit inconnue.')
  }
  const places  = await placeNames(auth, parcel)
  const address = await centerAddress(auth, stopdeskId)

  const baseOrderId = parcel.order_id ?? `FLW-${input.claimId.slice(-10).toUpperCase()}`
  return {
    order_id:         `${baseOrderId}-${type === 'EXCHANGE' ? 'ECH' : 'REN'}`,
    from_wilaya_name: places.from,
    firstname:        r.firstName,
    familyname:       r.lastName,
    contact_phone:    phone,
    address,
    to_wilaya_name:   places.wilaya,
    to_commune_name:  places.commune,
    product_list:     parcel.product_list,
    price:            input.amount,
    do_insurance:     parcel.do_insurance ?? false,
    declared_value:   declared,
    length, width, height, weight,
    freeshipping:     input.feePayer === 'VENDOR',
    is_stopdesk:      true,
    stopdesk_id:      stopdeskId,
    has_exchange:     type === 'EXCHANGE',
    ...(type === 'EXCHANGE' ? { product_to_collect: parcel.product_list } : {}),
  }
}

/**
 * Colis annexe de retour d'un échange, au mieux : exactement un colis
 * `is_exchange` sous cet order_id, autre que le colis principal. Ne lève
 * jamais : introuvable, ambigu ou Yalidine en erreur → null.
 */
async function findReturnParcel(auth: YalidineAuth, orderId: string, mainTracking: string): Promise<CreatedParcel | null> {
  try {
    const { items } = await findExchangeParcels(auth, orderId)
    const annex = items.filter((p) =>
      p.tracking !== mainTracking && (p.is_exchange === true || p.parcel_sub_type?.toLowerCase() === 'exchange'))
    if (annex.length !== 1) return null
    return { role: 'RETURN', externalParcelId: annex[0].tracking, trackingNumber: annex[0].tracking }
  } catch {
    return null
  }
}

/**
 * Création chez Yalidine : le colis principal (rôle NEW), puis pour un échange
 * son colis annexe de retour s'il est retrouvé (rôle RETURN). Lève un
 * `YalidineError` si la création elle-même échoue.
 */
export async function createYalidineOperation(auth: YalidineAuth, request: YalidineParcelInput): Promise<CreatedOperation> {
  const { tracking } = await createParcel(auth, request)
  const parcels: CreatedParcel[] = [{ role: 'NEW', externalParcelId: tracking, trackingNumber: tracking }]
  if (request.has_exchange) {
    const annex = await findReturnParcel(auth, request.order_id, tracking)
    if (annex) parcels.push(annex)
  }
  return { parcels, deliveryPrice: null, returnPrice: null }
}
