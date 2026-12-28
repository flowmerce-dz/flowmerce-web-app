// lib/delivery/yalidine/operations.ts — Flowmerce
//
// Opérations logistiques chez Yalidine, pour lib/delivery/operations.ts.
// Serveur uniquement. Valent aussi pour Guepex (même API) : les messages
// affichés au marchand portent le nom du transporteur visé (`apiOf(auth).name`).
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
// `order_id` du nouveau colis : celui d'origine suivi de -ECH ou -REN. Yalidine
// n'impose son unicité qu'à l'intérieur d'une même requête, plusieurs colis
// peuvent le porter (doc §3.1, §3.2) : avant de créer, le colis est cherché
// sous cet order_id. Si un premier envoi a abouti malgré une erreur (délai
// dépassé), la nouvelle tentative le reprend au lieu d'en créer un second.
//
// Champs numériques : entiers (doc §3.1) ; `price` et `declared_value` de 0 à
// 150000, dimensions et poids ≥ 0.
//
// Colis retour d'un échange : Yalidine crée un colis annexe (`is_exchange`) que
// sa réponse de création ne renvoie pas. Il est cherché au mieux (filtre non
// documenté) à la création, puis à chaque rafraîchissement du suivi tant qu'il
// manque (adapter.findExchangeReturnParcel). Introuvable, l'opération est
// suivie sur le colis principal (adapter.exchangeReturnOptional).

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
  apiOf,
  createParcel,
  findExchangeParcels,
  findParcelsByOrderId,
  getCenter,
  getParcel,
  listCommunes,
  listWilayas,
  YALIDINE_API,
  YalidineError,
  type YalidineAuth,
  type YalidineParcel,
  type YalidineParcelInput,
  type YalidinePlace,
} from './client'

/**
 * Message affichable pour une erreur du transporteur (jamais le token).
 * `carrier` : nom affiché (Yalidine par défaut, Guepex).
 */
export function yalidineErrorMessage(err: unknown, phase: 'read' | 'create', carrier: string = YALIDINE_API.name): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof YalidineError)) return 'Une erreur est survenue. Réessayez.'
  switch (err.code) {
    case 'unauthorized': return `Identifiants ${carrier} refusés. Reconnectez ${carrier} dans Intégration livraison.`
    case 'rate_limited': return `Quota de requêtes ${carrier} atteint. Réessayez dans une minute.`
    case 'unreachable':  return `${carrier} est injoignable. Réessayez.`
    case 'timeout':
      return phase === 'create'
        ? `${carrier} n’a pas répondu à temps. Statut incertain, vérification en cours.`
        : `${carrier} n’a pas répondu à temps. Réessayez.`
    case 'search_incomplete':
      return `${carrier} n’a pas pu terminer la recherche anti-doublon. Statut incertain.`
    case 'unexpected':
      if (err.detail) return `${carrier} a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `${carrier} a refusé la demande (HTTP ${err.status}).`
      return `Réponse inattendue de ${carrier}. Réessayez.`
  }
}

const stopdeskOnly = (carrier: string) =>
  `Chez ${carrier}, Flowmerce ne crée ce colis qu’en point relais (stop desk), et le colis d’origine a été livré à domicile. Créez-le depuis votre espace ${carrier}.`

/** Centre du colis d'origine ; lève si le colis n'a pas été livré en point relais. */
function stopdeskOf(parcel: YalidineParcel, carrier: string): number {
  if (parcel.is_stopdesk !== true) throw new OperationInputError(stopdeskOnly(carrier))
  if (parcel.stopdesk_id === null) throw new OperationInputError(`Point relais du colis d’origine inconnu chez ${carrier}.`)
  return parcel.stopdesk_id
}

const unavailable = (carrier: string) => `Cette opération n’est pas disponible chez ${carrier}.`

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
  const carrier = apiOf(auth).name
  if (!automatic(type)) throw new OperationInputError(unavailable(carrier))
  const parcel   = await getParcel(auth, target.externalParcelId)
  stopdeskOf(parcel, carrier)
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

/** Plafond de `price` et `declared_value` (doc §3.1). */
export const YALIDINE_MAX_AMOUNT = 150_000

/** Entier ≥ 0 tel que Yalidine l'exige (doc §3.1), ou null si la valeur est absente ou invalide. */
const toUint = (n: number | null): number | null =>
  n !== null && Number.isFinite(n) && n >= 0 ? Math.round(n) : null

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
    throw new OperationInputError(`Wilaya ou commune du colis d’origine introuvable chez ${apiOf(auth).name}.`)
  }
  return { from, wilaya, commune }
}

/**
 * Adresse exigée par Yalidine à la création, même en stop desk (doc §3.1 :
 * « Adresse du destinataire », obligatoire sans condition). Celle du
 * destinataire est masquée en GET : celle du centre (GET /centers/:id, champ
 * `address` documenté au §7) la remplace. À confirmer en test réel : que
 * Yalidine accepte une adresse de centre dans ce champ.
 */
async function centerAddress(auth: YalidineAuth, centerId: number): Promise<string> {
  const center  = await getCenter(auth, centerId)
  const address = center.address ?? center.name
  if (!address) throw new OperationInputError(`Adresse du point relais introuvable chez ${apiOf(auth).name}.`)
  return address.slice(0, 255)
}

/** Construit la référence déterministe propre à la réclamation (ex. FLW-CLM123-ECH). */
function claimReference(claimId: string, type: DeliveryOperationType): string {
  const suffix = type === 'EXCHANGE' ? 'ECH' : 'REN'
  return `FLW-${claimId.toUpperCase()}-${suffix}`
}

/** Relit le colis d'origine et construit le colis à créer, sans rien créer. */
export async function buildYalidineOperation(
  auth:  YalidineAuth,
  type:  DeliveryOperationType,
  input: OperationInput,
): Promise<YalidineParcelInput> {
  const carrier = apiOf(auth).name
  if (!automatic(type)) throw new OperationInputError(unavailable(carrier))

  const r = input.recipient
  if (!r || !r.firstName || !r.lastName || !r.phone) {
    throw new OperationInputError('Renseignez le prénom, le nom et le téléphone du destinataire.')
  }
  const phone = normalizeAlgerianPhone(r.phone)
  if (!phone) throw new OperationInputError('Téléphone du destinataire invalide.')

  const parcel     = await getParcel(auth, input.externalParcelId)
  const stopdeskId = stopdeskOf(parcel, carrier)
  if (!parcel.product_list) throw new OperationInputError(`Produit du colis d'origine inconnu chez ${carrier}.`)
  const [length, width, height, weight] = [parcel.length, parcel.width, parcel.height, parcel.weight].map(toUint)
  if (length === null || width === null || height === null || weight === null) {
    throw new OperationInputError(`Dimensions ou poids du colis d'origine inconnus chez ${carrier}.`)
  }
  const declared = toUint(input.flowmercePrice ?? parcel.declared_value)
  if (declared === null) throw new OperationInputError('Valeur déclarée du produit inconnue.')
  if (declared > YALIDINE_MAX_AMOUNT) {
    throw new OperationInputError(`Valeur déclarée trop élevée : ${carrier} accepte ${YALIDINE_MAX_AMOUNT} DA au plus.`)
  }
  const price = toUint(input.amount)
  if (price === null) throw new OperationInputError('Montant à encaisser invalide.')
  if (price > YALIDINE_MAX_AMOUNT) {
    throw new OperationInputError(`Montant à encaisser trop élevé : ${carrier} accepte ${YALIDINE_MAX_AMOUNT} DA au plus.`)
  }
  const places  = await placeNames(auth, parcel)
  const address = await centerAddress(auth, stopdeskId)

  // Référence déterministe par réclamation (pas par commande d'origine) pour éviter
  // qu'une deuxième réclamation sur la même commande ne récupère le colis de la première.
  const orderId = claimReference(input.claimId, type)
  return {
    order_id:         orderId,
    from_wilaya_name: places.from,
    firstname:        r.firstName,
    familyname:       r.lastName,
    contact_phone:    phone,
    address,
    to_wilaya_name:   places.wilaya,
    to_commune_name:  places.commune,
    product_list:     parcel.product_list,
    price,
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
 * Colis annexe de retour d'un échange : exactement un colis `is_exchange` (ou
 * `parcel_sub_type` « exchange ») autre que le colis principal ; sinon null.
 */
function pickReturnParcel(items: readonly YalidineParcel[], mainTracking: string): CreatedParcel | null {
  const annex = items.filter((p) =>
    p.tracking !== mainTracking && (p.is_exchange === true || p.parcel_sub_type?.toLowerCase() === 'exchange'))
  if (annex.length !== 1) return null
  return { role: 'RETURN', externalParcelId: annex[0].tracking, trackingNumber: annex[0].tracking }
}

/**
 * Colis annexe de retour d'un échange, au mieux, à la création. Ne lève
 * jamais : introuvable, ambigu ou Yalidine en erreur → null (il sera
 * recherché à nouveau par le suivi, `findYalidineExchangeReturnParcel`).
 */
async function findReturnParcel(auth: YalidineAuth, orderId: string, mainTracking: string): Promise<CreatedParcel | null> {
  try {
    const { items } = await findExchangeParcels(auth, orderId)
    return pickReturnParcel(items, mainTracking)
  } catch {
    return null
  }
}

/**
 * Colis retour d'un échange recherché après coup (suivi) : relit le colis
 * principal pour son `order_id` (GET /parcels/:tracking), puis même règle
 * qu'à la création (GET /parcels?order_id=&is_exchange=1). Deux requêtes.
 * Lève un `YalidineError`.
 */
export async function findYalidineExchangeReturnParcel(
  auth:         YalidineAuth,
  mainTracking: string,
  options:      { signal?: AbortSignal } = {},
): Promise<CreatedParcel | null> {
  const main = await getParcel(auth, mainTracking, options)
  if (!main.order_id) return null
  const { items } = await findExchangeParcels(auth, main.order_id, options)
  return pickReturnParcel(items, mainTracking)
}

/**
 * Colis déjà créé sous cet order_id (hors colis annexes d'échange) : celui
 * d'un premier envoi qui a abouti malgré une erreur. Yalidine accepte
 * plusieurs colis sous un même order_id : sans ce contrôle, une nouvelle
 * tentative créerait un doublon. Plusieurs colis : refus, le marchand
 * vérifie. Lève un `YalidineError` si la recherche échoue (rien n'est créé).
 *
 * Pour la compatibilité ascendante, on recherche aussi l'ancien format
 * basé sur le n° de commande d'origine (<order_id>-ECH/REN).
 */
async function existingParcel(auth: YalidineAuth, orderId: string, legacyOrderId?: string): Promise<string | null> {
  const searchIds = [orderId]
  if (legacyOrderId && legacyOrderId !== orderId) searchIds.push(legacyOrderId)

  for (const id of searchIds) {
    const page = await findParcelsByOrderId(auth, id)
    const own  = page.items.filter((p) =>
      p.order_id === id && p.is_exchange !== true && p.parcel_sub_type?.toLowerCase() !== 'exchange')
    if (own.length > 1 || page.hasMore) {
      const carrier = apiOf(auth).name
      throw new OperationInputError(`Plusieurs colis portent déjà le n° de commande ${id} chez ${carrier}. Vérifiez dans votre espace ${carrier}.`)
    }
    if (own.length === 1) return own[0].tracking
  }
  return null
}

/**
 * Création chez Yalidine : le colis principal (rôle NEW), repris s'il existe
 * déjà sous cet order_id, sinon créé ; puis pour un échange
 * son colis annexe de retour s'il est retrouvé (rôle RETURN). Lève un
 * `YalidineError` si la création elle-même échoue.
 */
export async function createYalidineOperation(auth: YalidineAuth, request: YalidineParcelInput): Promise<CreatedOperation> {
  // Pour la compatibilité, on extrait l'ancien format potentiel depuis le colis d'origine
  // Mais ici on n'a pas accès au colis d'origine. La recherche legacy se fait
  // dans findExistingYalidineOperation qui a le contexte complet.
  const tracking = (await existingParcel(auth, request.order_id)) ?? (await createParcel(auth, request)).tracking
  return withReturnParcel(auth, tracking, request.order_id, request.has_exchange)
}

async function withReturnParcel(auth: YalidineAuth, tracking: string, orderId: string, exchange: boolean): Promise<CreatedOperation> {
  const parcels: CreatedParcel[] = [{ role: 'NEW', externalParcelId: tracking, trackingNumber: tracking }]
  if (exchange) {
    const annex = await findReturnParcel(auth, orderId, tracking)
    if (annex) parcels.push(annex)
  }
  return { parcels, deliveryPrice: null, returnPrice: null }
}

/**
 * Opération déjà créée sous cet order_id (`…-ECH` / `…-REN`) : son colis
 * principal, et pour un échange son colis annexe s'il est retrouvé. `null` :
 * aucun. Plusieurs colis : `OperationInputError`. Lève un `YalidineError`.
*
 * Pour les opérations créées AVANT ce correctif, la référence stockée est
 * l'ancien format (<order_id_original>-ECH/REN). Pour les nouvelles, c'est
 * le format par réclamation (FLW-<claimId>-ECH/REN). On recherche exactement
 * la référence fournie (qui vient de `externalReference` stocké en base).
 */
export async function findExistingYalidineOperation(
  auth:    YalidineAuth,
  type:    DeliveryOperationType,
  orderId: string,
): Promise<CreatedOperation | null> {
  const tracking = await existingParcel(auth, orderId)
  return tracking ? withReturnParcel(auth, tracking, orderId, type === 'EXCHANGE') : null
}
