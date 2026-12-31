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
// Point relais (stop desk) UNIQUEMENT, même si le colis d'origine a été livré à
// domicile. Le marchand choisit le bureau parmi ceux de la wilaya de destination
// du colis d'origine (GET /centers?wilaya_id=) ; celui du colis d'origine est
// présélectionné s'il y figure. À la création, la liste est relue et le bureau
// revérifié : wilaya, commune et adresse viennent de LUI, pas du colis d'origine.
// `is_stopdesk` est absent des réponses réelles de Guepex : il ne sert qu'à
// écarter la présélection quand il vaut explicitement false.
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
// 150000. Dimensions et poids : ceux du colis d'origine, sinon (absents ou à 0)
// les valeurs par défaut (./config.ts).
//
// Colis retour d'un échange : Yalidine crée un colis annexe (`is_exchange`) que
// sa réponse de création ne renvoie pas. Il est cherché au mieux (filtre non
// documenté) à la création, puis à chaque rafraîchissement du suivi tant qu'il
// manque (adapter.findExchangeReturnParcel). Introuvable, l'opération est
// suivie sur le colis principal (adapter.exchangeReturnOptional).

import type { DeliveryOperationType } from '@prisma/client'
import { deliveryErrorCode, OperationInputError } from '@/lib/delivery/errors'
import { log } from '@/lib/logger'
import type {
  CreatedOperation,
  CreatedParcel,
  DeliveryDesk,
  OperationInput,
  OperationPreview,
  OperationTarget,
  PickupDesk,
} from '@/lib/delivery/types'
import {
  apiOf,
  createParcel,
  findCenter,
  findExchangeParcels,
  findParcelsByOrderId,
  getDeskFees,
  getParcel,
  listCenters,
  listWilayas,
  YALIDINE_API,
  YalidineDeskListError,
  YalidineError,
  type YalidineAuth,
  type YalidineCenter,
  type YalidineDeskFees,
  type YalidineParcel,
  type YalidineParcelInput,
} from './client'
import { defaultYalidineDimensions, defaultYalidineWeightKg, type YalidineDimensions } from './config'

/**
 * Message affichable pour une erreur du transporteur (jamais le token).
 * `carrier` : nom affiché (Yalidine par défaut, Guepex).
 */
export function yalidineErrorMessage(err: unknown, phase: 'read' | 'create', carrier: string = YALIDINE_API.name): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof YalidineError)) return 'Une erreur est survenue. Réessayez.'
  if (err instanceof YalidineDeskListError) {
    return `Liste des bureaux ${carrier} indisponible : rien n’a été créé. Réessayez dans quelques minutes.`
  }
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

// ── Bureaux (stop desk) ──────────────────────────────────────────────────────

/** Wilaya de destination du colis d'origine ; par son nom si l'identifiant manque. */
async function destinationWilaya(auth: YalidineAuth, parcel: YalidineParcel): Promise<number> {
  const id = parcel.to_wilaya_id
    ?? (parcel.to_wilaya_name ? (await listWilayas(auth)).find((w) => w.name === parcel.to_wilaya_name)?.id ?? null : null)
  if (id === null) throw new OperationInputError(`Wilaya du colis d’origine introuvable chez ${apiOf(auth).name}.`)
  return id
}

/**
 * Bureaux de la wilaya de destination du colis d'origine, triés par commune
 * puis par nom. Aucun : `OperationInputError`. Liste indisponible :
 * `YalidineDeskListError` (identifiants refusés et quota gardent leur message).
 */
async function centersFor(auth: YalidineAuth, parcel: YalidineParcel, wilayaId: number): Promise<YalidineCenter[]> {
  const carrier = apiOf(auth).name
  let centers: YalidineCenter[]
  try {
    centers = await listCenters(auth, wilayaId)
  } catch (err) {
    if (err instanceof YalidineError && err.code !== 'unauthorized' && err.code !== 'rate_limited') throw new YalidineDeskListError(err)
    throw err
  }
  if (centers.length === 0) {
    throw new OperationInputError(
      `Aucun bureau ${carrier} dans la wilaya ${parcel.to_wilaya_name ?? wilayaId} : ce colis ne peut pas être créé en stop desk. Rien n’a été créé.`,
    )
  }
  const compare = (a: string | null, b: string | null) => (a ?? '').localeCompare(b ?? '', 'fr')
  return centers.sort((a, b) => compare(a.commune_name, b.commune_name) || compare(a.name, b.name))
}

const toDesk = (c: YalidineCenter, fee: number | null): DeliveryDesk =>
  ({ code: String(c.center_id), name: c.name ?? `Bureau ${c.center_id}`, commune: c.commune_name, fee })

/** Délai laissé aux tarifs : ils sont indicatifs, la fenêtre n'attend pas plus. */
const FEES_TIMEOUT_MS = 5_000
/** Poids inclus dans le tarif, et poids volumétrique d'un cm³ (doc §7). */
const INCLUDED_KG     = 5
const VOLUMETRIC_RATE = 0.0002

/**
 * Tarifs stop desk vers la wilaya des bureaux. Purement indicatifs : tarif
 * illisible → null, la fenêtre s'ouvre quand même (« estimation indisponible »).
 */
async function deskFees(auth: YalidineAuth, parcel: YalidineParcel, toWilayaId: number): Promise<YalidineDeskFees | null> {
  try {
    const from = parcel.from_wilaya_id
      ?? (await listWilayas(auth)).find((w) => w.name !== null && w.name === parcel.from_wilaya_name)?.id ?? null
    return from === null ? null : await getDeskFees(auth, from, toWilayaId, { signal: AbortSignal.timeout(FEES_TIMEOUT_MS) })
  } catch (err) {
    log.info('delivery.rate_unavailable', { provider: apiOf(auth).name, err: deliveryErrorCode(err) })
    return null
  }
}

/**
 * Frais estimés vers un bureau : tarif stop desk de sa commune, plus le
 * surpoids du colis qui serait envoyé. Inconnus (commune sans tarif, surpoids
 * sans son prix) : null, jamais un montant partiel.
 */
function estimateDeskFee(fees: YalidineDeskFees | null, center: YalidineCenter, parcel: YalidineParcel): number | null {
  const base = center.commune_id === null ? undefined : fees?.byCommune.get(center.commune_id)
  if (!fees || base === undefined) return null
  const { length, width, height } = dimensionsOf(parcel)
  const extraKg = Math.max(weightOf(parcel), length * width * height * VOLUMETRIC_RATE) - INCLUDED_KG
  if (extraKg <= 0) return Math.round(base)
  return fees.oversizeFee === null ? null : Math.round(base + extraKg * fees.oversizeFee)
}

/**
 * Bureau du colis d'origine, s'il est encore proposé. `is_stopdesk` absent
 * (Guepex) n'y change rien ; seul false (livré à domicile) l'écarte.
 */
function originalDesk(parcel: YalidineParcel, centers: readonly YalidineCenter[]): string | null {
  if (parcel.is_stopdesk === false || parcel.stopdesk_id === null) return null
  return centers.some((c) => c.center_id === parcel.stopdesk_id) ? String(parcel.stopdesk_id) : null
}

/**
 * Bureau choisi, revérifié dans la liste relue : il existe et appartient à la
 * wilaya du client. Rend ce que la création exige. L'adresse est obligatoire
 * même en stop desk (doc §3.1) et celle du destinataire est masquée en GET :
 * celle du bureau (à défaut son nom) la remplace. À confirmer en test réel :
 * que le transporteur accepte une adresse de bureau dans ce champ.
 */
async function checkedDesk(auth: YalidineAuth, parcel: YalidineParcel, code: string) {
  const carrier = apiOf(auth).name
  const centers = await centersFor(auth, parcel, await destinationWilaya(auth, parcel))
  const center  = centers.find((c) => String(c.center_id) === code)
  if (!center || center.center_id === null) {
    throw new OperationInputError(`Bureau ${carrier} inconnu ou hors de la wilaya du client : choisissez-en un dans la liste.`)
  }
  const address = center.address ?? center.name
  if (!address || !center.commune_name || !center.wilaya_name) {
    throw new OperationInputError(`Adresse, commune ou wilaya de ce bureau inconnue chez ${carrier} : choisissez-en un autre.`)
  }
  return { id: center.center_id, address: address.slice(0, 255), commune: center.commune_name, wilaya: center.wilaya_name }
}

/**
 * Bureau où le client retirera le colis créé : `stopdesk_id` relu sur le colis,
 * puis son adresse (GET /centers). Adresse illisible : nom et commune portés
 * par le colis. `null` : bureau inconnu. Lève si le colis lui-même est illisible.
 */
export async function fetchYalidinePickupDesk(
  auth:     YalidineAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<PickupDesk | null> {
  const parcel = await getParcel(auth, tracking, options)
  if (parcel.stopdesk_id === null) return null
  const center = await findCenter(auth, parcel.stopdesk_id, options).catch(() => null)
  const name   = center?.name ?? parcel.stopdesk_name
  if (!name) return null
  return { name, address: center?.address ?? null, commune: center?.commune_name ?? parcel.to_commune_name }
}

const unavailable = (carrier: string) => `Cette opération n’est pas disponible chez ${carrier}.`

const automatic = (type: DeliveryOperationType): type is 'EXCHANGE' | 'REPAIR_RESEND' =>
  type === 'EXCHANGE' || type === 'REPAIR_RESEND'

/**
 * Fenêtre de confirmation : relit le colis et les bureaux de sa wilaya de
 * destination. Nom et téléphone à vérifier ; l'adresse n'est pas demandée
 * (celle du bureau choisi). N'écrit rien. Aucun bureau ou liste indisponible :
 * lève, la fenêtre affiche le motif et rien ne peut être confirmé.
 */
export async function previewYalidineOperation(
  auth:    YalidineAuth,
  type:    DeliveryOperationType,
  target:  OperationTarget,
): Promise<OperationPreview> {
  const carrier = apiOf(auth).name
  if (!automatic(type)) throw new OperationInputError(unavailable(carrier))
  const parcel   = await getParcel(auth, target.externalParcelId)
  const wilayaId = await destinationWilaya(auth, parcel)
  const centers  = await centersFor(auth, parcel, wilayaId)
  const fees     = await deskFees(auth, parcel, wilayaId)
  const desk     = originalDesk(parcel, centers)
  const products = parcel.product_list ? [{ productId: parcel.tracking, name: parcel.product_list, sku: null }] : []
  return {
    products,
    preselectedProductId: products[0]?.productId ?? null,
    // Frais par bureau (`desks[].fee`), jamais ici : ils prérempliraient le montant
    // à encaisser quand le client paie, alors que le transporteur les lui
    // facture déjà lui-même (`freeshipping: false`). Il paierait deux fois.
    estimatedFees:        null,
    recipientRequired:    true,
    recipientAddress:     false,
    deliveryMode: {
      value:        'STOP_DESK',
      detected:     true,
      stopDeskOnly: true,
      fees:         { HOME: null, STOP_DESK: null },
      desks:        centers.map((c) => toDesk(c, estimateDeskFee(fees, c, parcel))),
      desk,
      note: desk
        ? 'Bureau du colis d’origine présélectionné. Vous pouvez en choisir un autre dans la même wilaya.'
        : 'Choisissez le bureau où le client retirera son colis, dans la wilaya de sa commande.',
    },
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

/** Entier ≥ 1, ou null si la valeur est absente, à 0 ou invalide (0,4 kg → 1, jamais 0). */
const toPositiveInt = (n: number | null): number | null =>
  n !== null && Number.isFinite(n) && n > 0 ? Math.max(1, Math.round(n)) : null

/** Dimensions du colis d'origine si les trois sont connues, sinon les valeurs par défaut. */
function dimensionsOf(parcel: YalidineParcel): YalidineDimensions {
  const [length, width, height] = [parcel.length, parcel.width, parcel.height].map(toPositiveInt)
  return length !== null && width !== null && height !== null ? { length, width, height } : defaultYalidineDimensions()
}

/** Poids déclaré du colis à créer : celui d'origine, sinon la valeur par défaut. */
const weightOf = (parcel: YalidineParcel): number => toPositiveInt(parcel.weight) ?? defaultYalidineWeightKg()

/** Nom de la wilaya de l'expéditeur, exigé à la création : celle du colis d'origine. */
async function originWilaya(auth: YalidineAuth, parcel: YalidineParcel): Promise<string> {
  const name = parcel.from_wilaya_name
    ?? (parcel.from_wilaya_id !== null ? (await listWilayas(auth)).find((w) => w.id === parcel.from_wilaya_id)?.name ?? null : null)
  if (!name) throw new OperationInputError(`Wilaya d’expédition du colis d’origine introuvable chez ${apiOf(auth).name}.`)
  return name
}

/** Construit la référence déterministe propre à la réclamation (ex. FLW-CLM123-ECH). */
function claimReference(claimId: string, type: DeliveryOperationType): string {
  const suffix = type === 'EXCHANGE' ? 'ECH' : 'REN'
  return `FLW-${claimId.toUpperCase()}-${suffix}`
}

/** Relit le colis d'origine, revérifie le bureau choisi et construit le colis à créer, sans rien créer. */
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

  // Bureau absent : refus immédiat, sans aucun appel.
  const stationCode = input.stationCode?.trim() ?? ''
  if (!stationCode) throw new OperationInputError(`Choisissez le bureau ${carrier} où le client retirera son colis.`)

  const parcel = await getParcel(auth, input.externalParcelId)
  if (!parcel.product_list) throw new OperationInputError(`Produit du colis d'origine inconnu chez ${carrier}.`)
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
  const desk = await checkedDesk(auth, parcel, stationCode)
  const from = await originWilaya(auth, parcel)

  // Référence déterministe par réclamation (pas par commande d'origine) pour éviter
  // qu'une deuxième réclamation sur la même commande ne récupère le colis de la première.
  const orderId = claimReference(input.claimId, type)
  return {
    order_id:         orderId,
    from_wilaya_name: from,
    firstname:        r.firstName,
    familyname:       r.lastName,
    contact_phone:    phone,
    address:          desk.address,
    to_wilaya_name:   desk.wilaya,
    to_commune_name:  desk.commune,
    product_list:     parcel.product_list,
    price,
    do_insurance:     parcel.do_insurance ?? false,
    declared_value:   declared,
    ...dimensionsOf(parcel),
    weight:           weightOf(parcel),
    freeshipping:     input.feePayer === 'VENDOR',
    is_stopdesk:      true,
    stopdesk_id:      desk.id,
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
