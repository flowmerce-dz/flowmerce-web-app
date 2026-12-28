// lib/delivery/zimou/operations.ts — Flowmerce
//
// Opérations logistiques chez Zimou Express, pour lib/delivery/operations.ts.
// Serveur uniquement.
//
//   Exchange → EXCHANGE        POST /v3/packages avec `returned_product`
//                              (désignation de l'ancien produit). DÉSACTIVÉ
//                              par défaut (ZIMOU_EXCHANGE_ENABLED, config.ts) :
//                              à confirmer par test réel / support Zimou que
//                              ce seul champ fait de ce colis un échange.
//   Repair   → REPAIR_RESEND   POST /v3/packages classique, `price` 0 : seuls
//                              les frais de livraison, à la charge du client
//                              ou du marchand (`free_delivery`).
//   Remboursement et réparation étape 1 : étapes manuelles du marchand
//   (adapter.manualSteps), jamais d'appel ici.
//
// Mode de livraison : celui du colis d'origine. Domicile → même type de
// livraison, même adresse ; point relais → `delivery_type` « Point relais » et
// même `office_id`. Wilaya et commune reprises (ID de préférence, doc §7).
//
// Destinataire : les données client ne sont PAS masquées chez Zimou (doc §3) :
// nom, prénom, téléphones et adresse sont repris du colis d'origine, sous les
// noms de champs de l'API (`client_first_name`, `client_last_name`), jamais
// d'après les libellés du dashboard (inversés, doc §8). Ils ne font que
// transiter ; rien n'est journalisé.
//
// `order_id` du nouveau colis : celui d'origine suivi de -ECH ou -REN. Avant
// de créer, ce n° est recherché : si un premier envoi a abouti malgré une
// erreur (délai dépassé), la nouvelle tentative le reprend au lieu d'en créer
// un second.
//
// Colis retour d'un échange : non suivi (l'API ne documente aucun lien
// exploitable) ; l'échange est suivi sur le seul nouveau colis
// (adapter.exchangeReturnOptional).

import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import { DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import type { CreatedOperation, OperationInput, OperationPreview, OperationTarget } from '@/lib/delivery/types'
import { createPackage, getPackage, ZimouError, type ZimouAuth, type ZimouPackage, type ZimouPackageInput } from './client'
import { zimouExchangeEnabled } from './config'
import { findPackagesByOrderId } from './shipments'

const CARRIER = DELIVERY_PROVIDERS.ZIMOU.label

/** Message affichable pour une erreur Zimou (jamais le token). */
export function zimouErrorMessage(err: unknown, phase: 'read' | 'create'): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof ZimouError)) return 'Une erreur est survenue. Réessayez.'
  switch (err.code) {
    case 'unauthorized': return `Token ${CARRIER} refusé. Reconnectez ${CARRIER} dans Intégration livraison.`
    case 'rate_limited': return `Quota de requêtes ${CARRIER} atteint. Réessayez dans une minute.`
    case 'unreachable':  return `${CARRIER} est injoignable. Réessayez.`
    case 'timeout':
      return phase === 'create'
        ? `${CARRIER} n’a pas répondu à temps. Statut incertain, vérification en cours.`
        : `${CARRIER} n’a pas répondu à temps. Réessayez.`
    case 'search_incomplete':
      return `${CARRIER} n’a pas pu terminer la recherche anti-doublon. Statut incertain.`
    case 'unexpected':
      if (err.detail) return `${CARRIER} a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `${CARRIER} a refusé la demande (HTTP ${err.status}).`
      return `Réponse inattendue de ${CARRIER}. Réessayez.`
  }
}

const UNAVAILABLE       = `Cette opération n’est pas disponible chez ${CARRIER}.`
const EXCHANGE_DISABLED = `L’échange n’est pas encore disponible chez ${CARRIER}.`

/** Opérations créées chez Zimou ; l'échange seulement s'il est activé. */
function assertAutomatic(type: DeliveryOperationType): asserts type is 'EXCHANGE' | 'REPAIR_RESEND' {
  if (type === 'REPAIR_RESEND') return
  if (type === 'EXCHANGE') {
    if (!zimouExchangeEnabled()) throw new OperationInputError(EXCHANGE_DISABLED)
    return
  }
  throw new OperationInputError(UNAVAILABLE)
}

/** Type de livraison « point relais » (ID 3, doc §3). */
export const ZIMOU_STOPDESK_DELIVERY_TYPE = 'Point relais'

/**
 * Noms des types de livraison par ID, relevés dans le dashboard (doc §3), à
 * défaut d'un nom dans la réponse de l'API (forme non documentée).
 */
const DELIVERY_TYPE_NAMES: Readonly<Record<number, string>> = {
  2:  'Express',
  3:  ZIMOU_STOPDESK_DELIVERY_TYPE,
  4:  'Economy Express',
  5:  'Yalidine',
  6:  'ZR Express',
  7:  'Maystro_ delivery',
  10: 'Economique Express',
  11: 'Flexible',
  12: 'Express - VIP',
}

const isStopdeskType = (name: string) => name.trim().toLowerCase() === ZIMOU_STOPDESK_DELIVERY_TYPE.toLowerCase()

/** Mode de livraison du colis d'origine, repris tel quel. Lève si inconnu. */
function deliveryModeOf(pkg: ZimouPackage): Pick<ZimouPackageInput, 'delivery_type' | 'office_id'> {
  // Point relais : `office_id` renseigné (null pour un envoi à domicile, doc §3).
  if (pkg.office_id !== null) return { delivery_type: ZIMOU_STOPDESK_DELIVERY_TYPE, office_id: pkg.office_id }
  const typeId = pkg.delivery_type_id ?? pkg.delivery_type.id
  const name   = pkg.delivery_type.name ?? (typeId !== null ? DELIVERY_TYPE_NAMES[typeId] : undefined)
  if (!name) throw new OperationInputError(`Type de livraison du colis d’origine inconnu chez ${CARRIER}.`)
  if (isStopdeskType(name)) throw new OperationInputError(`Point relais du colis d’origine inconnu chez ${CARRIER}.`)
  return { delivery_type: name }
}

/** Wilaya ou commune : ID de préférence (doc §7), sinon nom. */
function place(id: number | null, ref: ZimouPackage['wilaya']): number | string | null {
  return id ?? ref.id ?? ref.name
}

/** `what` : sujet accordé, ex. « Adresse du colis d’origine inconnue ». */
const missing = (what: string) => new OperationInputError(`${what} chez ${CARRIER}.`)

/**
 * Données reprises du colis d'origine, contrôlées avant tout appel de
 * création. Seuls les colis e-commerce sont repris : pour un colis
 * warehouse / dropship / marketplace, `name` porte des codes de stock et
 * d'autres champs sont exigés (doc §3).
 */
function originalFields(pkg: ZimouPackage) {
  if (pkg.type !== null && pkg.type.toLowerCase() !== 'ecommerce') {
    throw new OperationInputError(`Le colis d’origine n’est pas un colis e-commerce chez ${CARRIER} (${pkg.type}). Créez ce colis depuis votre espace ${CARRIER}.`)
  }
  if (!pkg.name) throw missing('Produit du colis d’origine inconnu')
  if (!pkg.client_first_name || !pkg.client_last_name) throw missing('Nom du client du colis d’origine inconnu')
  if (!pkg.client_phone) throw missing('Téléphone du client du colis d’origine inconnu')
  if (!pkg.address) throw missing('Adresse du colis d’origine inconnue')
  const wilaya  = place(pkg.wilaya_id, pkg.wilaya)
  const commune = place(pkg.commune_id, pkg.commune)
  if (wilaya === null) throw missing('Wilaya du colis d’origine inconnue')
  if (commune === null) throw missing('Commune du colis d’origine inconnue')
  return {
    name:              pkg.name,
    client_first_name: pkg.client_first_name,
    client_last_name:  pkg.client_last_name,
    client_phone:      pkg.client_phone,
    address:           pkg.address,
    wilaya,
    commune,
    ...deliveryModeOf(pkg),
  }
}

/** Fenêtre de confirmation : relit le colis et contrôle qu'il est repris tel quel. N'écrit rien. */
export async function previewZimouOperation(
  auth:   ZimouAuth,
  type:   DeliveryOperationType,
  target: OperationTarget,
): Promise<OperationPreview> {
  assertAutomatic(type)
  const pkg = await getPackage(auth, target.externalParcelId)
  originalFields(pkg)
  const products = pkg.name ? [{ productId: pkg.id, name: pkg.name, sku: null }] : []
  // Destinataire repris du colis d'origine : rien à saisir (`recipientRequired` absent).
  return { products, preselectedProductId: products[0]?.productId ?? null, estimatedFees: null }
}

/** Construit la référence déterministe propre à la réclamation (ex. FLW-CLM123-ECH). */
function claimReference(claimId: string, type: DeliveryOperationType): string {
  const suffix = type === 'EXCHANGE' ? 'ECH' : 'REN'
  return `FLW-${claimId.toUpperCase()}-${suffix}`
}

/** Relit le colis d'origine et construit le colis à créer, sans rien créer. */
export async function buildZimouOperation(
  auth:  ZimouAuth,
  type:  DeliveryOperationType,
  input: OperationInput,
): Promise<ZimouPackageInput> {
  assertAutomatic(type)
  const pkg    = await getPackage(auth, input.externalParcelId)
  const fields = originalFields(pkg)

  const exchange = type === 'EXCHANGE'
  const amount   = exchange ? Math.round(input.amount) : 0
  if (!Number.isFinite(amount) || amount < 0) throw new OperationInputError('Montant à encaisser invalide.')
  const ref = input.claimId.slice(-10).toUpperCase()

  // Référence déterministe par réclamation (pas par commande d'origine) pour éviter
  // qu'une deuxième réclamation sur la même commande ne récupère le colis de la première.
  const orderId = claimReference(input.claimId, type)
  return {
    type:             'ecommerce',
    ...fields,
    ...(pkg.client_phone2 ? { client_phone2: pkg.client_phone2 } : {}),
    order_id:         orderId,
    // Échange : montant encaissé auprès du client ; renvoi : 0 (frais seuls).
    price:            amount,
    // true : livraison incluse dans le prix, payée par le marchand (doc §3).
    free_delivery:    input.feePayer === 'VENDOR',
    // Champ obligatoire : repris du colis d'origine ; absent, colis fermé.
    can_be_opened:    pkg.can_be_opened ?? false,
    ...(exchange ? { returned_product: fields.name } : {}),
    observation:      `Flowmerce – réclamation ${ref}${exchange ? ' (échange)' : ' (renvoi après réparation)'}`,
    ...(pkg.weight !== null && pkg.weight > 0 ? { weight: pkg.weight } : {}),
  }
}

/**
 * Colis déjà créé sous cet order_id : celui d'un premier envoi qui a abouti
 * malgré une erreur. Plusieurs : refus, le marchand vérifie. Lève un
 * `ZimouError` si la recherche échoue (rien n'est créé).
*
 * Pour la compatibilité ascendante avec les opérations créées avant ce
 * correctif, on accepte aussi l'ancien format basé sur le n° de commande
 * d'origine. Mais à la création, on ne passe que la nouvelle référence
 * déterministe par réclamation.
 */
async function existingPackage(auth: ZimouAuth, orderId: string, legacyOrderId?: string): Promise<ZimouPackage | null> {
  const searchIds = [orderId]
  if (legacyOrderId && legacyOrderId !== orderId) searchIds.push(legacyOrderId)

  for (const id of searchIds) {
    const { packages } = await findPackagesByOrderId(auth, id)
    if (packages.length > 1) {
      throw new OperationInputError(`Plusieurs colis portent déjà le n° de commande ${id} chez ${CARRIER}. Vérifiez dans votre espace ${CARRIER}.`)
    }
    if (packages.length === 1) return packages[0]
  }
  return null
}

/** Création chez Zimou : le nouveau colis (rôle NEW), repris s'il existe déjà. Lève. */
export async function createZimouOperation(auth: ZimouAuth, request: ZimouPackageInput): Promise<CreatedOperation> {
  const existing = await existingPackage(auth, request.order_id)
  const created  = existing
    ? { id: existing.id, trackingCode: existing.tracking_code }
    : await createPackage(auth, request)
  return zimouOperation(created.id, created.trackingCode)
}

function zimouOperation(id: string, trackingCode: string | null): CreatedOperation {
  return {
    parcels:       [{ role: 'NEW', externalParcelId: id, trackingNumber: trackingCode }],
    deliveryPrice: null,
    returnPrice:   null,
  }
}

/**
 * Opération déjà créée sous ce n° de commande (`…-ECH` / `…-REN`) : son colis.
 * `null` : aucun. Plusieurs : `OperationInputError`. Lève un `ZimouError`.
 */
export async function findExistingZimouOperation(auth: ZimouAuth, orderId: string): Promise<CreatedOperation | null> {
  const existing = await existingPackage(auth, orderId)
  return existing ? zimouOperation(existing.id, existing.tracking_code) : null
}
