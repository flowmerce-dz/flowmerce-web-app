// lib/delivery/yalidine/operations.ts — Flowmerce
//
// Opérations logistiques chez Yalidine, pour lib/delivery/operations.ts.
// Serveur uniquement.
//
//   Exchange → EXCHANGE        POST /parcels, has_exchange = true, le livreur
//                              reprend `product_to_collect` à la livraison
//   Repair   → REPAIR_RESEND   POST /parcels, renvoi du produit réparé
//   Remboursement et récupération seule : non pris en charge (capabilities).
//
// Destinataire : nom, prénom, téléphone et adresse sont MASQUÉS par Yalidine
// sur le colis d'origine ; jamais repris. Le marchand les saisit dans la
// fenêtre de confirmation (`OperationInput.recipient`). Wilaya, commune,
// point relais, produit, valeur déclarée et dimensions viennent du colis
// d'origine. Création par noms : un identifiant seul est traduit via
// /wilayas ou /communes.
//
// `order_id` du nouveau colis : celui d'origine suivi de -ECH ou -REN. Une
// nouvelle tentative réutilise le même : si un premier envoi a abouti malgré
// une erreur, Yalidine refuse le doublon au lieu de créer un second colis.

import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import type {
  CreatedOperation,
  OperationInput,
  OperationPreview,
  OperationTarget,
} from '@/lib/delivery/types'
import {
  createParcel,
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

/** Fenêtre de confirmation : relit le colis. Destinataire à saisir. N'écrit rien. */
export async function previewYalidineOperation(
  auth:    YalidineAuth,
  _type:   DeliveryOperationType,
  target:  OperationTarget,
): Promise<OperationPreview> {
  const parcel   = await getParcel(auth, target.externalParcelId)
  const products = parcel.product_list ? [{ productId: parcel.tracking, name: parcel.product_list, sku: null }] : []
  return {
    products,
    preselectedProductId: products[0]?.productId ?? null,
    estimatedFees:        null,
    recipientRequired:    true,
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

/** Relit le colis d'origine et construit le colis à créer, sans rien créer. */
export async function buildYalidineOperation(
  auth:  YalidineAuth,
  type:  DeliveryOperationType,
  input: OperationInput,
): Promise<YalidineParcelInput> {
  if (type !== 'EXCHANGE' && type !== 'REPAIR_RESEND') {
    throw new OperationInputError('Cette opération n’est pas disponible chez Yalidine.')
  }

  const r = input.recipient
  if (!r || !r.firstName || !r.lastName || !r.phone || !r.address) {
    throw new OperationInputError('Renseignez le prénom, le nom, le téléphone et l’adresse du destinataire.')
  }
  const phone = normalizeAlgerianPhone(r.phone)
  if (!phone) throw new OperationInputError('Téléphone du destinataire invalide.')

  const parcel = await getParcel(auth, input.externalParcelId)
  if (!parcel.product_list) throw new OperationInputError('Produit du colis d’origine inconnu chez Yalidine.')
  const { length, width, height, weight } = parcel
  if (!positive(length) || !positive(width) || !positive(height) || !positive(weight)) {
    throw new OperationInputError('Dimensions ou poids du colis d’origine inconnus chez Yalidine.')
  }
  const declared = input.flowmercePrice ?? parcel.declared_value
  if (declared === null || !Number.isFinite(declared) || declared < 0) {
    throw new OperationInputError('Valeur déclarée du produit inconnue.')
  }
  const stopdesk = parcel.is_stopdesk === true
  if (stopdesk && parcel.stopdesk_id === null) {
    throw new OperationInputError('Point relais du colis d’origine inconnu chez Yalidine.')
  }
  const places = await placeNames(auth, parcel)

  const baseOrderId = parcel.order_id ?? `FLW-${input.claimId.slice(-10).toUpperCase()}`
  return {
    order_id:         `${baseOrderId}-${type === 'EXCHANGE' ? 'ECH' : 'REN'}`,
    from_wilaya_name: places.from,
    firstname:        r.firstName,
    familyname:       r.lastName,
    contact_phone:    phone,
    address:          r.address,
    to_wilaya_name:   places.wilaya,
    to_commune_name:  places.commune,
    product_list:     parcel.product_list,
    price:            input.amount,
    do_insurance:     parcel.do_insurance ?? false,
    declared_value:   declared,
    length, width, height, weight,
    freeshipping:     input.feePayer === 'VENDOR',
    is_stopdesk:      stopdesk,
    ...(stopdesk ? { stopdesk_id: parcel.stopdesk_id! } : {}),
    has_exchange:     type === 'EXCHANGE',
    ...(type === 'EXCHANGE' ? { product_to_collect: parcel.product_list } : {}),
  }
}

/**
 * Création chez Yalidine. Un seul colis, rôle NEW (l'échange se fait à la
 * livraison : aucun colis retour distinct n'est renvoyé). Lève un `YalidineError`.
 */
export async function createYalidineOperation(auth: YalidineAuth, request: YalidineParcelInput): Promise<CreatedOperation> {
  const { tracking } = await createParcel(auth, request)
  return {
    parcels:       [{ role: 'NEW', externalParcelId: tracking, trackingNumber: tracking }],
    deliveryPrice: null,
    returnPrice:   null,
  }
}
