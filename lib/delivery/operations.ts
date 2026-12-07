// lib/delivery/operations.ts — Flowmerce
//
// Opérations logistiques chez ZR Express, déclenchées par le marchand depuis
// une réclamation approuvée. Serveur uniquement.
//
// Proposées seulement si : réclamation APPROVED, colis ZR connu
// (`ClaimShipment.externalParcelId`), intégration ZR active. Selon la décision :
//   Exchange → EXCHANGE        POST /parcels/exchange
//   Refund   → REFUND          POST /parcels/refund  (isReturned, montant rendu)
//   Repair   → REPAIR_PICKUP   POST /parcels/refund  (isReturned, montant 0)
//              REPAIR_RESEND   POST /parcels, une fois le produit revenu chez
//                              le marchand (étape 1 terminée)
//
// Sens de `amount` :
//   EXCHANGE, REPAIR_RESEND : encaissé par le livreur auprès du client ;
//   REFUND                  : rendu au client, déduit du solde ZR du marchand ;
//   REPAIR_PICKUP           : toujours 0.
//
// Idempotence : l'opération est enregistrée PENDING sous l'unicité
// (réclamation, type) AVANT l'appel de création. Un second clic trouve la
// ligne et n'appelle pas ZR. Un échec passe la ligne en FAILED et autorise une
// nouvelle tentative ; une ligne PENDING abandonnée (processus interrompu) est
// reprenable après PENDING_STALE_MS.
//
// Données client : le client, l'adresse et les téléphones du colis d'origine
// ne font que transiter vers ZR. Rien n'est journalisé hormis des
// identifiants et des codes.

import type {
  DeliveryFeePayer,
  DeliveryOperationRequestStatus,
  DeliveryOperationType,
  Prisma,
} from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { extractReturnReason } from '@/lib/services/product-returns'
import { getActiveDeliveryCredentials } from './credentials'
import { defaultParcelWeightKg } from './config'
import { markDeliveryIntegrationUnverified } from './integrations'
import {
  createExchange,
  createParcel,
  createRefund,
  getDeliveryRate,
  getParcelForOperation,
  searchProducts,
  ZrExpressError,
  type ZrAuth,
  type ZrCatalogProduct,
  type ZrOperationParcel,
  type ZrOperationResult,
} from './zr-express/client'
import {
  buildExchangeBody,
  buildRefundBody,
  buildResendBody,
  findClaimedProduct,
  operationDescription,
  OperationBodyError,
  resolveOperationProduct,
} from './zr-express/operation-bodies'

const PROVIDER = 'ZR_EXPRESS' as const

/** Délai au-delà duquel une opération PENDING est tenue pour abandonnée. */
export const PENDING_STALE_MS = 5 * 60_000

export const MAX_AMOUNT   = 10_000_000
export const MAX_QUANTITY = 20

export const OPERATION_FOR_DECISION: Readonly<Record<string, DeliveryOperationType>> = {
  Exchange: 'EXCHANGE',
  Refund:   'REFUND',
  Repair:   'REPAIR_PICKUP',
}

export const NOT_RETURNABLE_MESSAGE = 'ZR n’autorise pas de retour sur ce colis.'

// ── Règles pures ─────────────────────────────────────────────────────────────

/** Motifs « défaut ou erreur de produit » : frais à la charge du marchand par défaut. */
const VENDOR_FAULT_REASONS = new Set<string>([
  'Produit défectueux',
  'Produit contrefait',
  'Produit endommagé livraison',
  'Panne après utilisation',
  'Ne correspond pas',
  'Erreur de commande vendeur',
  'Pièces manquantes',
])

export function defaultFeePayer(reason: string | null): DeliveryFeePayer {
  return reason && VENDOR_FAULT_REASONS.has(reason) ? 'VENDOR' : 'CUSTOMER'
}

export interface OperationRow {
  type:           DeliveryOperationType
  requestStatus:  DeliveryOperationRequestStatus
  logisticStatus: string | null
  updatedAt:      Date
}

/** Une opération peut être (re)lancée : échouée, ou PENDING abandonnée. */
export function isRetryable(op: Pick<OperationRow, 'requestStatus' | 'updatedAt'>, now: Date): boolean {
  if (op.requestStatus === 'FAILED') return true
  return op.requestStatus === 'PENDING' && now.getTime() - op.updatedAt.getTime() > PENDING_STALE_MS
}

export interface EligibilityClaim {
  status:     string
  aiDecision: string | null
  shipment:   { provider: string; externalParcelId: string | null } | null
  deliveryOperations: readonly OperationRow[]
}

/**
 * Actions proposables sur cette réclamation, dans l'ordre. Vide pour un
 * marchand sans ZR, une réclamation non approuvée ou sans colis ZR connu.
 */
export function availableActions(
  claim:             EligibilityClaim,
  integrationActive: boolean,
  now:               Date = new Date(),
): DeliveryOperationType[] {
  if (!integrationActive || claim.status !== 'APPROVED') return []
  if (claim.shipment?.provider !== PROVIDER || !claim.shipment.externalParcelId) return []
  const base = claim.aiDecision ? OPERATION_FOR_DECISION[claim.aiDecision] : undefined
  if (!base) return []

  const ops = claim.deliveryOperations
  const candidates: DeliveryOperationType[] = [base]
  if (base === 'REPAIR_PICKUP') {
    const pickup = ops.find((o) => o.type === 'REPAIR_PICKUP')
    if (pickup?.requestStatus === 'CREATED' && pickup.logisticStatus === 'COMPLETED') candidates.push('REPAIR_RESEND')
  }
  return candidates.filter((type) => {
    const op = ops.find((o) => o.type === type)
    return !op || isRetryable(op, now)
  })
}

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
        ? 'ZR Express n’a pas répondu à temps. L’opération a peut-être été créée : vérifiez dans votre espace ZR avant de réessayer.'
        : 'ZR Express n’a pas répondu à temps. Réessayez.'
    case 'unexpected':
      if (err.status === 400 || err.status === 409 || err.status === 422) {
        return `ZR a refusé la demande (HTTP ${err.status})${err.detail ? ` : ${err.detail}` : '.'}`
      }
      return 'Réponse inattendue de ZR Express. Réessayez.'
  }
}

// ── Lecture ──────────────────────────────────────────────────────────────────

const CLAIM_SELECT = {
  id: true, vendorId: true, status: true, aiDecision: true, mlInput: true, description: true, prediction: true,
  shipment: { select: { provider: true, externalParcelId: true, matchedProductSku: true } },
  deliveryOperations: { select: { id: true, type: true, requestStatus: true, logisticStatus: true, updatedAt: true } },
} satisfies Prisma.ClaimSelect

type LoadedClaim = Prisma.ClaimGetPayload<{ select: typeof CLAIM_SELECT }>

async function loadClaim(vendorId: string, claimId: string): Promise<LoadedClaim | null> {
  const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: CLAIM_SELECT })
  // Isolation : le vendorId vient de la session, jamais du navigateur.
  return claim && claim.vendorId === vendorId ? claim : null
}

export async function isZrIntegrationActive(vendorId: string): Promise<boolean> {
  const row = await prisma.deliveryIntegration.findUnique({
    where:  { vendorId_provider: { vendorId, provider: PROVIDER } },
    select: { isActive: true },
  })
  return !!row?.isActive
}

function productPriceOf(claim: LoadedClaim): number | null {
  const p = (claim.prediction as Record<string, unknown> | null)?.productPrice
  return typeof p === 'number' && Number.isFinite(p) && p >= 0 ? p : null
}

type Ctx =
  | { ok: true; claim: LoadedClaim; auth: Required<ZrAuth>; parcelId: string }
  | { ok: false; error: string }

const NOT_ALLOWED = 'Cette action n’est pas disponible pour cette réclamation.'

async function context(vendorId: string, claimId: string, type: DeliveryOperationType): Promise<Ctx> {
  const claim = await loadClaim(vendorId, claimId)
  if (!claim) return { ok: false, error: 'Réclamation introuvable.' }
  const active = await isZrIntegrationActive(vendorId)
  if (!availableActions(claim, active).includes(type)) return { ok: false, error: NOT_ALLOWED }

  const creds = await getActiveDeliveryCredentials(vendorId, PROVIDER)
  if (!creds.ok) {
    return {
      ok: false,
      error: creds.reason === 'unreadable'
        ? 'Les identifiants ZR enregistrés ne peuvent plus être lus. Reconnectez ZR Express.'
        : NOT_ALLOWED,
    }
  }
  return {
    ok:       true,
    claim,
    auth:     { secretKey: creds.credentials.secretKey, tenantId: creds.credentials.tenantId },
    parcelId: claim.shipment!.externalParcelId!,
  }
}

async function onZrError(vendorId: string, err: unknown, event: string, extra: Record<string, unknown>) {
  const code = err instanceof ZrExpressError ? err.code : err instanceof OperationBodyError ? 'invalid_body' : 'internal'
  log.warn(event, { vendorId, provider: PROVIDER, err: code, status: err instanceof ZrExpressError ? err.status ?? null : null, ...extra })
  if (code === 'unauthorized') {
    await markDeliveryIntegrationUnverified(vendorId, PROVIDER).catch(() => {})
  }
}

// ── Fenêtre de confirmation ──────────────────────────────────────────────────

export interface DraftProduct {
  productId: string
  name:      string | null
  sku:       string | null
}

export interface OperationDraft {
  type:                 DeliveryOperationType
  /** Produits du colis d'origine (nom et SKU seulement). */
  products:             DraftProduct[]
  preselectedProductId: string | null
  defaultFeePayer:      DeliveryFeePayer
  /** Montant prérempli selon le payeur des frais. */
  amounts:              Record<DeliveryFeePayer, number>
  amountEditable:       boolean
  /** Frais estimés ; null : « estimation indisponible ». */
  estimatedFees:        number | null
}

export type PrepareResult = { ok: true; draft: OperationDraft } | { ok: false; error: string }

async function estimateRate(auth: Required<ZrAuth>, parcel: ZrOperationParcel): Promise<number | null> {
  const targets = [parcel.deliveryAddress?.cityTerritoryId, parcel.deliveryAddress?.districtTerritoryId]
    .filter((t): t is string => !!t)
  for (const territory of targets) {
    try {
      const rate = await getDeliveryRate(auth, territory, parcel.deliveryType)
      if (rate !== null) return rate
    } catch (err) {
      log.info('delivery.rate_unavailable', { provider: PROVIDER, err: err instanceof ZrExpressError ? err.code : 'internal' })
      return null
    }
  }
  return null
}

/**
 * Données de la fenêtre de confirmation. Recharge le colis chez ZR : s'il
 * refuse un retour (`canBeReturned === false`), rien n'est proposé, sauf pour
 * le renvoi après réparation. N'écrit rien.
 */
export async function prepareOperation(
  vendorId: string,
  claimId:  string,
  type:     DeliveryOperationType,
): Promise<PrepareResult> {
  const ctx = await context(vendorId, claimId, type)
  if (!ctx.ok) return ctx

  let parcel: ZrOperationParcel
  try {
    parcel = await getParcelForOperation(ctx.auth, ctx.parcelId)
  } catch (err) {
    await onZrError(vendorId, err, 'delivery.operation_prepare_failed', { claimId, type })
    return { ok: false, error: zrErrorMessage(err, 'read') }
  }
  if (type !== 'REPAIR_RESEND' && parcel.canBeReturned === false) {
    return { ok: false, error: NOT_RETURNABLE_MESSAGE }
  }

  const claimed  = findClaimedProduct(parcel, ctx.claim.shipment?.matchedProductSku ?? null)
  const reason   = extractReturnReason(ctx.claim.mlInput, ctx.claim.description)
  const products = parcel.orderedProducts
    .filter((p): p is typeof p & { productId: string } => !!p.productId)
    .map((p) => ({ productId: p.productId, name: p.productName, sku: p.productSku }))

  const base = {
    type,
    products,
    preselectedProductId: claimed?.productId ?? null,
    defaultFeePayer:      defaultFeePayer(reason),
  }

  switch (type) {
    case 'EXCHANGE':
      return {
        ok: true,
        draft: {
          ...base,
          amounts:        { VENDOR: 0, CUSTOMER: parcel.returnPrice ?? 0 },
          amountEditable: true,
          estimatedFees:  parcel.returnPrice,
        },
      }
    case 'REFUND': {
      const price = productPriceOf(ctx.claim) ?? 0
      return {
        ok: true,
        draft: { ...base, amounts: { VENDOR: price, CUSTOMER: price }, amountEditable: true, estimatedFees: await estimateRate(ctx.auth, parcel) },
      }
    }
    case 'REPAIR_PICKUP':
      return {
        ok: true,
        draft: { ...base, amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: false, estimatedFees: await estimateRate(ctx.auth, parcel) },
      }
    case 'REPAIR_RESEND':
      return {
        ok: true,
        draft: { ...base, amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: true, estimatedFees: await estimateRate(ctx.auth, parcel) },
      }
  }
}

// ── Catalogue ────────────────────────────────────────────────────────────────

export type CatalogResult = { ok: true; products: ZrCatalogProduct[] } | { ok: false; error: string }

/** Recherche dans le catalogue ZR du marchand, pour un échange vers un autre produit. */
export async function searchCatalog(vendorId: string, claimId: string, keyword: string): Promise<CatalogResult> {
  const term = keyword.trim().slice(0, 100)
  if (term.length < 2) return { ok: true, products: [] }
  const ctx = await context(vendorId, claimId, 'EXCHANGE')
  if (!ctx.ok) return ctx
  try {
    return { ok: true, products: await searchProducts(ctx.auth, term) }
  } catch (err) {
    await onZrError(vendorId, err, 'delivery.catalog_search_failed', { claimId })
    return { ok: false, error: zrErrorMessage(err, 'read') }
  }
}

// ── Création ─────────────────────────────────────────────────────────────────

export interface CreateOperationInput {
  vendorId:  string
  userId:    string | null
  claimId:   string
  type:      DeliveryOperationType
  amount:    number
  feePayer:  DeliveryFeePayer
  /** Produit du colis d'origine (échange) ; par défaut le produit réclamé. */
  productId?: string | null
  /** Autre produit, choisi dans le catalogue ZR (échange seulement). */
  catalogProduct?: ZrCatalogProduct | null
  /** Quantité (échange) ; 1 par défaut. */
  quantity?: number
}

export type CreateOperationResult =
  | { ok: true; operationId: string }
  | { ok: false; error: string; code: 'not_allowed' | 'invalid' | 'not_returnable' | 'busy' | 'zr' }

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002'
}

/**
 * Prend le verrou (réclamation, type) : crée la ligne PENDING, ou reprend une
 * ligne FAILED / PENDING abandonnée par une mise à jour conditionnelle. Deux
 * soumissions simultanées : une seule obtient le verrou.
 */
async function acquireSlot(
  claimId: string,
  type:    DeliveryOperationType,
  data:    { amount: number; feePayer: DeliveryFeePayer; createdById: string | null },
  now:     Date,
): Promise<{ id: string } | null> {
  try {
    const row = await prisma.deliveryOperation.create({
      data:   { claimId, provider: PROVIDER, type, requestStatus: 'PENDING', ...data },
      select: { id: true },
    })
    return row
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
  }
  const existing = await prisma.deliveryOperation.findUnique({
    where:  { claimId_type: { claimId, type } },
    select: { id: true, requestStatus: true, updatedAt: true },
  })
  if (!existing || !isRetryable(existing, now)) return null
  const { count } = await prisma.deliveryOperation.updateMany({
    where: { id: existing.id, requestStatus: existing.requestStatus, updatedAt: existing.updatedAt },
    data:  { ...data, requestStatus: 'PENDING', errorMessage: null, logisticStatus: null },
  })
  return count === 1 ? { id: existing.id } : null
}

function validQuantity(q: number | undefined): number | null {
  const n = q ?? 1
  return Number.isInteger(n) && n >= 1 && n <= MAX_QUANTITY ? n : null
}

/**
 * Crée l'opération chez ZR, une seule fois. Ne lève pas sur une erreur ZR ;
 * une erreur de base de données est propagée.
 */
export async function createOperation(input: CreateOperationInput): Promise<CreateOperationResult> {
  const { vendorId, claimId, type } = input
  const now = new Date()

  const amount = type === 'REPAIR_PICKUP' ? 0 : input.amount
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) {
    return { ok: false, code: 'invalid', error: 'Montant invalide.' }
  }
  if (input.feePayer !== 'VENDOR' && input.feePayer !== 'CUSTOMER') {
    return { ok: false, code: 'invalid', error: 'Payeur des frais invalide.' }
  }
  const quantity = type === 'EXCHANGE' ? validQuantity(input.quantity) : 1
  if (quantity === null) return { ok: false, code: 'invalid', error: 'Quantité invalide.' }

  const ctx = await context(vendorId, claimId, type)
  if (!ctx.ok) return { ok: false, code: 'not_allowed', error: ctx.error }

  // 1. Colis d'origine, rechargé : données fraîches et contrôle du retour.
  let parcel: ZrOperationParcel
  try {
    parcel = await getParcelForOperation(ctx.auth, ctx.parcelId)
  } catch (err) {
    await onZrError(vendorId, err, 'delivery.operation_prepare_failed', { claimId, type })
    return { ok: false, code: 'zr', error: zrErrorMessage(err, 'read') }
  }
  if (type !== 'REPAIR_RESEND' && parcel.canBeReturned === false) {
    return { ok: false, code: 'not_returnable', error: NOT_RETURNABLE_MESSAGE }
  }

  // 2. Corps de la requête, construit avant toute écriture.
  const description = operationDescription(claimId)
  const weightKg    = parcel.weight ?? defaultParcelWeightKg()
  let body: unknown
  try {
    if (type === 'EXCHANGE' || type === 'REPAIR_RESEND') {
      const claimed  = findClaimedProduct(parcel, ctx.claim.shipment?.matchedProductSku ?? null)
      const original = type === 'EXCHANGE' && input.productId
        ? parcel.orderedProducts.find((p) => p.productId === input.productId) ?? null
        : claimed
      const product = resolveOperationProduct({
        original,
        catalog:        type === 'EXCHANGE' ? input.catalogProduct ?? null : null,
        quantity,
        flowmercePrice: productPriceOf(ctx.claim),
      })
      body = type === 'EXCHANGE'
        ? buildExchangeBody(parcel, { product, amount, description, weightKg })
        : buildResendBody(parcel, { product, amount, description, weightKg })
    } else {
      body = buildRefundBody(parcel, { amount, description })
    }
  } catch (err) {
    if (err instanceof OperationBodyError) return { ok: false, code: 'invalid', error: err.message }
    throw err
  }

  // 3. Verrou anti double soumission, AVANT l'appel de création.
  const slot = await acquireSlot(claimId, type, { amount, feePayer: input.feePayer, createdById: input.userId }, now)
  if (!slot) {
    log.info('delivery.operation_busy', { vendorId, claimId, type })
    return { ok: false, code: 'busy', error: 'Cette opération est déjà en cours de création ou déjà créée.' }
  }

  // 4. Création chez ZR.
  let result: ZrOperationResult
  try {
    result = type === 'EXCHANGE'
      ? await createExchange(ctx.auth, body)
      : type === 'REPAIR_RESEND'
        ? await createParcel(ctx.auth, body)
        : await createRefund(ctx.auth, body)
  } catch (err) {
    await onZrError(vendorId, err, 'delivery.operation_create_failed', { claimId, type, operationId: slot.id })
    const message = zrErrorMessage(err, 'create')
    await prisma.deliveryOperation.update({
      where: { id: slot.id },
      data:  { requestStatus: 'FAILED', errorMessage: message },
    })
    return { ok: false, code: 'zr', error: message }
  }

  // 5. Enregistrement de ce que ZR a créé.
  const parcels = [
    result.newParcel    ? { role: 'NEW' as const,    ...result.newParcel }    : null,
    result.returnParcel ? { role: 'RETURN' as const, ...result.returnParcel } : null,
  ].filter((p): p is NonNullable<typeof p> => p !== null)

  try {
    await prisma.$transaction(async (tx) => {
      await tx.deliveryOperation.update({
        where: { id: slot.id },
        data:  {
          requestStatus:  'CREATED',
          logisticStatus: 'CREATED',
          deliveryPrice:  result.deliveryPrice,
          returnPrice:    result.returnPrice,
          errorMessage:   null,
        },
      })
      if (parcels.length > 0) {
        await tx.deliveryParcel.createMany({
          data: parcels.map((p) => ({
            operationId:      slot.id,
            role:             p.role,
            externalParcelId: p.parcelId,
            trackingNumber:   p.trackingNumber,
          })),
        })
      }
    })
  } catch (err) {
    // Créée chez ZR, mais pas enregistrée : la ligne reste PENDING. Les
    // identifiants de colis (pas des données client) permettent de la rattacher.
    log.error('delivery.operation_persist_failed', {
      vendorId, claimId, type, operationId: slot.id,
      parcels: parcels.map((p) => p.parcelId),
      err: err instanceof Error ? err.name : 'unknown',
    })
    throw err
  }

  if (parcels.length === 0) log.warn('delivery.operation_untracked', { vendorId, claimId, type, operationId: slot.id })
  log.info('delivery.operation_created', { vendorId, claimId, type, operationId: slot.id })
  return { ok: true, operationId: slot.id }
}
