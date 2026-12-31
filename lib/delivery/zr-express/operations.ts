// lib/delivery/zr-express/operations.ts — Flowmerce
//
// Opérations logistiques chez ZR Express, pour lib/delivery/operations.ts
// (qui porte l'éligibilité, l'idempotence et l'enregistrement). Serveur
// uniquement.
//
//   Exchange → EXCHANGE        POST /parcels/exchange
//   Refund   → REFUND          POST /parcels/refund  (isReturned, montant rendu)
//   Repair   → REPAIR_PICKUP   aucun appel : étape manuelle
//                              (adapter.manualSteps), ZR refusant un montant à 0
//              REPAIR_RESEND   POST /parcels, une fois le produit revenu chez
//                              le marchand (étape 1 confirmée)
//
// Sens de `amount` :
//   EXCHANGE, REPAIR_RESEND : encaissé par le livreur auprès du client ;
//   REFUND                  : rendu au client, déduit du solde ZR du marchand ;
//                             supérieur à 0.
//
// Données client : le client, l'adresse et les téléphones du colis d'origine
// ne font que transiter vers ZR. Rien n'est journalisé hormis des codes.

import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import { log } from '@/lib/logger'
import type {
  CreatedOperation,
  CreatedParcel,
  OperationInput,
  OperationPreview,
  OperationTarget,
} from '@/lib/delivery/types'
import {
  createExchange,
  createParcel,
  createRefund,
  getDeliveryRate,
  getParcelForOperation,
  searchParcelsByExternalId,
  ZrExpressError,
  type ZrAuth,
  type ZrOperationParcel,
  type ZrOperationResult,
} from './client'
import { defaultParcelDimensions, defaultParcelWeightKg } from './config'
import {
  buildExchangeBody,
  buildRefundBody,
  buildResendBody,
  findClaimedProduct,
  operationDescription,
  operationExternalId,
  OperationBodyError,
  resolveOperationProduct,
} from './operation-bodies'

/** Demande de création préparée : endpoint choisi par le type, corps prêt. */
export interface ZrOperationRequest {
  type:       DeliveryOperationType
  body:       unknown
  /** `externalId` déterministe porté par le corps (`operationExternalId`). */
  externalId: string
}

/** Solde ZR du marchand trop bas : HTTP 409 « InsufficientFunds » (vu sur un remboursement réel). */
const INSUFFICIENT_FUNDS = /insufficient[\s_.-]*(funds|balance)/i

/** Message affichable pour une erreur ZR (jamais la clé, jamais de donnée client journalisée). */
export function zrErrorMessage(err: unknown, phase: 'read' | 'create'): string {
  if (err instanceof OperationBodyError) return err.message
  if (!(err instanceof ZrExpressError)) return 'Une erreur est survenue. Réessayez.'
  switch (err.code) {
    case 'unauthorized': return 'Clé API ZR refusée. Reconnectez ZR Express dans Intégration livraison.'
    case 'rate_limited': return 'Trop de requêtes vers ZR Express. Réessayez dans une minute.'
    case 'unreachable':  return 'ZR Express est injoignable. Réessayez.'
    case 'timeout':
      return phase === 'create'
        ? 'ZR Express n’a pas répondu à temps. Statut incertain, vérification en cours.'
        : 'ZR Express n’a pas répondu à temps. Réessayez.'
    case 'search_incomplete':
      return `ZR Express n’a pas pu terminer la recherche anti-doublon. Statut incertain.`
    case 'unexpected':
      if (err.status === 400 || err.status === 409 || err.status === 422) {
        if (err.detail && INSUFFICIENT_FUNDS.test(err.detail)) {
          return 'Votre solde ZR Express est insuffisant pour cette opération. Rechargez votre compte ZR, puis réessayez.'
        }
        return `ZR a refusé la demande (HTTP ${err.status})${err.detail ? ` : ${err.detail}` : '.'}`
      }
      return 'Réponse inattendue de ZR Express. Réessayez.'
  }
}

async function estimateRate(auth: Required<ZrAuth>, parcel: ZrOperationParcel): Promise<number | null> {
  const targets = [parcel.deliveryAddress?.cityTerritoryId, parcel.deliveryAddress?.districtTerritoryId]
    .filter((t): t is string => !!t)
  for (const territory of targets) {
    try {
      const rate = await getDeliveryRate(auth, territory, parcel.deliveryType)
      if (rate !== null) return rate
    } catch (err) {
      log.info('delivery.rate_unavailable', { provider: 'ZR_EXPRESS', err: err instanceof ZrExpressError ? err.code : 'internal' })
      return null
    }
  }
  return null
}

/**
 * Fenêtre de confirmation : recharge le colis chez ZR. N'écrit rien.
 *
 * `canBeReturned` n'est PAS un critère de blocage : non documenté, il vaut
 * false sur des colis livrés (cas normal d'une réclamation). C'est ZR qui
 * accepte ou refuse l'opération ; son refus (4xx) est affiché tel quel.
 */
export async function previewZrOperation(
  auth:   Required<ZrAuth>,
  type:   DeliveryOperationType,
  target: OperationTarget,
): Promise<OperationPreview> {
  const parcel   = await getParcelForOperation(auth, target.externalParcelId)
  const claimed  = findClaimedProduct(parcel, target.matchedProductSku)
  const products = parcel.orderedProducts
    .filter((p): p is typeof p & { productId: string } => !!p.productId)
    .map((p) => ({ productId: p.productId, name: p.productName, sku: p.productSku }))

  return {
    products,
    preselectedProductId: claimed?.productId ?? null,
    // Échange : le prix du retour est connu sur le colis ; sinon, tarif estimé.
    estimatedFees: type === 'EXCHANGE' ? parcel.returnPrice : await estimateRate(auth, parcel),
  }
}

/** Relit le colis d'origine et construit le corps, sans rien créer. */
export async function buildZrOperation(
  auth:  Required<ZrAuth>,
  type:  DeliveryOperationType,
  input: OperationInput,
): Promise<ZrOperationRequest> {
  // Étape manuelle (adapter.manualSteps) : jamais demandée à ZR.
  if (type === 'REPAIR_PICKUP') throw new OperationInputError('ZR Express ne récupère pas un produit à réparer.')

  // Colis d'origine, rechargé : données fraîches et contrôle du retour.
  const parcel      = await getParcelForOperation(auth, input.externalParcelId)
  const description = operationDescription(input.claimId)
  const externalId  = operationExternalId(input.claimId, type)
  const weightKg    = parcel.weight ?? defaultParcelWeightKg()
  const { amount }  = input

  if (type === 'EXCHANGE' || type === 'REPAIR_RESEND') {
    const claimed  = findClaimedProduct(parcel, input.matchedProductSku)
    const original = type === 'EXCHANGE' && input.productId
      ? parcel.orderedProducts.find((p) => p.productId === input.productId) ?? null
      : claimed
    const product = resolveOperationProduct({
      original,
      catalog:        type === 'EXCHANGE' ? input.catalogProduct : null,
      quantity:       input.quantity,
      flowmercePrice: input.flowmercePrice,
      defaultDimensions: defaultParcelDimensions(),
    })
    return {
      type,
      externalId,
      body: type === 'EXCHANGE'
        ? buildExchangeBody(parcel, { product, amount, description, weightKg, externalId })
        : buildResendBody(parcel, { product, amount, description, weightKg, externalId }),
    }
  }
  return { type, externalId, body: buildRefundBody(parcel, { amount, description, externalId }) }
}

/** Création chez ZR. Lève un `ZrExpressError`. */
export async function createZrOperation(auth: Required<ZrAuth>, request: ZrOperationRequest): Promise<CreatedOperation> {
  const result: ZrOperationResult = request.type === 'EXCHANGE'
    ? await createExchange(auth, request.body)
    : request.type === 'REPAIR_RESEND'
      ? await createParcel(auth, request.body)
      : await createRefund(auth, request.body)

  const parcels: CreatedParcel[] = []
  if (result.newParcel) {
    parcels.push({ role: 'NEW', externalParcelId: result.newParcel.parcelId, trackingNumber: result.newParcel.trackingNumber })
  }
  if (result.returnParcel) {
    parcels.push({ role: 'RETURN', externalParcelId: result.returnParcel.parcelId, trackingNumber: result.returnParcel.trackingNumber })
  }
  return { parcels, deliveryPrice: result.deliveryPrice, returnPrice: result.returnPrice }
}

/**
 * Opération déjà créée chez ZR sous cet `externalId` (`operationExternalId`) :
 * POST /parcels/search. Rôle des colis trouvés : remboursement et
 * récupération (créée avant l'étape manuelle) → colis retour ; renvoi → nouveau colis ; échange → selon
 * `isReturn`. `null` : aucun colis. Plus d'un colis par rôle, ou résultats
 * non lus : `OperationInputError` (le marchand vérifie dans son espace ZR).
 * Tarifs inconnus (non renvoyés par la recherche). Lève un `ZrExpressError`.
 */
export async function findExistingZrOperation(
  auth:       Required<ZrAuth>,
  type:       DeliveryOperationType,
  externalId: string,
  options:    { signal?: AbortSignal } = {},
): Promise<CreatedOperation | null> {
  const res = await searchParcelsByExternalId(auth, externalId, options)
  if (res.items.length === 0 && res.complete) return null

  const roleOf = (isReturn: boolean | null): CreatedParcel['role'] =>
    type === 'REFUND' || type === 'REPAIR_PICKUP' ? 'RETURN'
      : type === 'REPAIR_RESEND' ? 'NEW'
      : isReturn === true ? 'RETURN' : 'NEW'
  const parcels: CreatedParcel[] = res.items.map((p) => ({
    role:             roleOf(p.isReturn),
    externalParcelId: p.id,
    trackingNumber:   p.trackingNumber,
  }))
  const ambiguous = !res.complete
    || parcels.filter((p) => p.role === 'NEW').length > 1
    || parcels.filter((p) => p.role === 'RETURN').length > 1
  if (ambiguous) {
    throw new OperationInputError(
      `Plusieurs colis portent déjà la référence ${externalId} chez ZR Express. Vérifiez dans votre espace ZR.`,
    )
  }
  return { parcels, deliveryPrice: null, returnPrice: null }
}
