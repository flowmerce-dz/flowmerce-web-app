// lib/delivery/operations.ts — Flowmerce
//
// Opérations logistiques chez le transporteur du colis d'origine, déclenchées
// par le marchand depuis une réclamation approuvée. Serveur uniquement.
//
// Proposées seulement si : réclamation APPROVED, colis connu chez un
// transporteur (`ClaimShipment.externalParcelId`), intégration active chez ce
// transporteur, et opération prise en charge par lui (`capabilities`). Selon
// la décision :
//   Exchange → EXCHANGE
//   Refund   → REFUND
//   Repair   → REPAIR_PICKUP, puis REPAIR_RESEND une fois le produit revenu
//              chez le marchand (étape 1 terminée)
// La traduction en requêtes du transporteur vit dans son adaptateur
// (lib/delivery/<transporteur>/).
//
// Étapes manuelles (`adapter.manualSteps`) : opération que le transporteur ne
// fait pas (ex. remboursement chez Yalidine). Aucun appel au transporteur :
// elle est enregistrée « à faire » sous le même verrou, puis le marchand la
// confirme (`confirmManualStep`), une seule fois.
// Étape manuelle APRÈS un colis (`adapter.parcelManualSteps`, ex. Ecotrack :
// le livreur récupère le produit, le marchand rembourse lui-même) : le colis
// est créé chez le transporteur, puis l'étape est enregistrée « à faire » sur
// la même opération ; elle se termine à la confirmation du marchand.
//
// Idempotence : l'opération est enregistrée PENDING sous l'unicité
// (réclamation, type) AVANT l'appel de création. Un second clic trouve la
// ligne et n'appelle pas le transporteur. Un échec passe la ligne en FAILED et
// autorise une nouvelle tentative ; une ligne PENDING abandonnée (processus
// interrompu) est reprenable après PENDING_STALE_MS.
//
// Données client : le client, l'adresse et les téléphones du colis d'origine
// ne font que transiter vers le transporteur. Rien n'est journalisé hormis
// des identifiants et des codes.

import type {
  DeliveryFeePayer,
  DeliveryManualStep,
  DeliveryOperationRequestStatus,
  DeliveryOperationType,
  DeliveryProvider,
  Prisma,
} from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { extractReturnReason } from '@/lib/services/product-returns'
import { DELIVERY_ADAPTERS } from './adapters'
import { getActiveDeliveryCredentials } from './credentials'
import { DeliveryProviderError, deliveryErrorCode, OperationInputError } from './errors'
import { markDeliveryIntegrationUnverified } from './integrations'
import { isDeliveryProvider } from './providers'
import {
  DELIVERY_MODES,
  OPERATION_CAPABILITY,
  type CatalogProduct,
  type CreatedOperation,
  type DeliveryMode,
  type DeliveryModeChoice,
  type DeliveryProviderAdapter,
  type DraftProduct,
  type OperationPreview,
  type OperationRecipient,
} from './types'

export type { DraftProduct, OperationRecipient }

/** Délai au-delà duquel une opération PENDING est tenue pour abandonnée. */
export const PENDING_STALE_MS = 5 * 60_000

export const MAX_AMOUNT   = 10_000_000
export const MAX_QUANTITY = 20

export const OPERATION_FOR_DECISION: Readonly<Record<string, DeliveryOperationType>> = {
  Exchange: 'EXCHANGE',
  Refund:   'REFUND',
  Repair:   'REPAIR_PICKUP',
}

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

/** Transporteur du colis d'origine, s'il est connu de Flowmerce. */
function shipmentProvider(claim: Pick<EligibilityClaim, 'shipment'>): DeliveryProvider | null {
  const provider = claim.shipment?.provider
  return isDeliveryProvider(provider) ? provider : null
}

/**
 * Actions proposables sur cette réclamation, dans l'ordre. Vide pour un
 * marchand sans intégration active chez le transporteur du colis, une
 * réclamation non approuvée ou sans colis connu. Une opération que le
 * transporteur ne prend pas en charge (`capabilities`) n'est jamais proposée.
 * `integrationActive` : intégration du transporteur du colis.
 */
export function availableActions(
  claim:             EligibilityClaim,
  integrationActive: boolean,
  now:               Date = new Date(),
): DeliveryOperationType[] {
  if (!integrationActive || claim.status !== 'APPROVED') return []
  const provider = shipmentProvider(claim)
  if (!provider || !claim.shipment?.externalParcelId) return []
  const base = claim.aiDecision ? OPERATION_FOR_DECISION[claim.aiDecision] : undefined
  if (!base) return []
  const { capabilities, manualSteps } = DELIVERY_ADAPTERS[provider]

  const ops = claim.deliveryOperations
  const candidates: DeliveryOperationType[] = [base]
  if (base === 'REPAIR_PICKUP') {
    const pickup = ops.find((o) => o.type === 'REPAIR_PICKUP')
    if (pickup?.requestStatus === 'CREATED' && pickup.logisticStatus === 'COMPLETED') candidates.push('REPAIR_RESEND')
  }
  return candidates.filter((type) => {
    if (!capabilities[OPERATION_CAPABILITY[type]] && !manualSteps?.[type]) return false
    const op = ops.find((o) => o.type === type)
    return !op || isRetryable(op, now)
  })
}

// ── Lecture ──────────────────────────────────────────────────────────────────

const CLAIM_SELECT = {
  id: true, vendorId: true, status: true, aiDecision: true, mlInput: true, description: true, prediction: true,
  customerName: true, customerPhone: true,
  shipment: { select: { provider: true, externalParcelId: true, matchedProductSku: true } },
  deliveryOperations: { select: { id: true, type: true, requestStatus: true, logisticStatus: true, updatedAt: true } },
} satisfies Prisma.ClaimSelect

type LoadedClaim = Prisma.ClaimGetPayload<{ select: typeof CLAIM_SELECT }>

async function loadClaim(vendorId: string, claimId: string): Promise<LoadedClaim | null> {
  const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: CLAIM_SELECT })
  // Isolation : le vendorId vient de la session, jamais du navigateur.
  return claim && claim.vendorId === vendorId ? claim : null
}

/** Intégration du marchand chez ce transporteur, active. */
export async function isDeliveryIntegrationActive(vendorId: string, provider: DeliveryProvider): Promise<boolean> {
  const row = await prisma.deliveryIntegration.findUnique({
    where:  { vendorId_provider: { vendorId, provider } },
    select: { isActive: true },
  })
  return !!row?.isActive
}

function productPriceOf(claim: LoadedClaim): number | null {
  const p = (claim.prediction as Record<string, unknown> | null)?.productPrice
  return typeof p === 'number' && Number.isFinite(p) && p >= 0 ? p : null
}

type Ctx =
  | {
      ok:          true
      claim:       LoadedClaim
      provider:    DeliveryProvider
      adapter:     DeliveryProviderAdapter<unknown>
      /** Étape faite par le marchand : pas d'appel au transporteur, pas d'identifiants lus. */
      manualStep:  DeliveryManualStep | null
      credentials: unknown
      parcelId:    string
    }
  | { ok: false; error: string }

const NOT_ALLOWED = 'Cette action n’est pas disponible pour cette réclamation.'

async function context(vendorId: string, claimId: string, type: DeliveryOperationType): Promise<Ctx> {
  const claim = await loadClaim(vendorId, claimId)
  if (!claim) return { ok: false, error: 'Réclamation introuvable.' }
  const provider = shipmentProvider(claim)
  const active   = provider ? await isDeliveryIntegrationActive(vendorId, provider) : false
  if (!provider || !availableActions(claim, active).includes(type)) return { ok: false, error: NOT_ALLOWED }

  const adapter    = DELIVERY_ADAPTERS[provider]
  const manualStep = adapter.manualSteps?.[type] ?? null
  const base       = { ok: true as const, claim, provider, adapter, manualStep, parcelId: claim.shipment!.externalParcelId! }
  if (manualStep) return { ...base, credentials: null }

  const creds = await getActiveDeliveryCredentials(vendorId, provider)
  if (!creds.ok) {
    return {
      ok: false,
      error: creds.reason === 'unreadable' ? adapter.messages.credentialsUnreadable : NOT_ALLOWED,
    }
  }
  return { ...base, credentials: creds.credentials }
}

/**
 * Destinataire prérempli : nom de la réclamation (premier mot = prénom),
 * téléphone ; adresse vide à saisir, ou absente si le transporteur la déduit.
 */
function recipientPrefill(claim: LoadedClaim, withAddress: boolean): OperationRecipient {
  const [firstName = '', ...rest] = (claim.customerName ?? '').trim().split(/\s+/)
  const recipient: OperationRecipient = { firstName, lastName: rest.join(' '), phone: claim.customerPhone?.trim() ?? '' }
  return withAddress ? { ...recipient, address: '' } : recipient
}

export const RECIPIENT_MAX = { firstName: 100, lastName: 100, phone: 20, address: 255 } as const

/**
 * Destinataire saisi : champs nettoyés et bornés. null s'il n'a pas été fourni ;
 * `invalid` si un champ est trop long ou contient du HTML. Les champs requis
 * sont contrôlés par l'adaptateur, qui sait ce que son transporteur exige.
 */
function cleanRecipient(r: OperationRecipient | null | undefined): OperationRecipient | null | 'invalid' {
  if (!r) return null
  const out = {} as OperationRecipient
  for (const k of ['firstName', 'lastName', 'phone', 'address'] as const) {
    if (k === 'address' && r.address === undefined) continue
    const raw = r[k]
    const v = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
    if (v.length > RECIPIENT_MAX[k] || /[<>]/.test(v)) return 'invalid'
    out[k] = v
  }
  return out
}

async function onProviderError(
  vendorId: string,
  provider: DeliveryProvider,
  err:      unknown,
  event:    string,
  extra:    Record<string, unknown>,
) {
  const code = deliveryErrorCode(err)
  log.warn(event, { vendorId, provider, err: code, status: err instanceof DeliveryProviderError ? err.status ?? null : null, ...extra })
  if (code === 'unauthorized') {
    await markDeliveryIntegrationUnverified(vendorId, provider).catch(() => {})
  }
}

// ── Fenêtre de confirmation ──────────────────────────────────────────────────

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
  /**
   * Destinataire à saisir, prérempli avec le nom et le téléphone de la
   * réclamation. Absent : le transporteur reprend celui du colis d'origine.
   */
  recipient?:           OperationRecipient
  /** Étape faite par le marchand : rien n'est créé chez le transporteur. */
  manualStep?:          DeliveryManualStep
  /**
   * Étape que le marchand fera APRÈS le colis créé chez le transporteur
   * (`parcelManualSteps`) : ex. rembourser le client lui-même.
   */
  followUpStep?:        DeliveryManualStep
  /**
   * Mode de livraison prérempli (domicile / stop desk), modifiable par le
   * marchand. Absent : le transporteur ne le propose pas.
   */
  deliveryMode?:        DeliveryModeChoice
}

export type PrepareResult = { ok: true; draft: OperationDraft } | { ok: false; error: string }

/**
 * Données de la fenêtre de confirmation. Relit le colis chez le transporteur.
 * N'écrit rien. C'est le transporteur qui accepte ou refuse l'opération ; son
 * refus est affiché tel quel.
 */
export async function prepareOperation(
  vendorId: string,
  claimId:  string,
  type:     DeliveryOperationType,
): Promise<PrepareResult> {
  const ctx = await context(vendorId, claimId, type)
  if (!ctx.ok) return ctx

  let preview: OperationPreview = { products: [], preselectedProductId: null, estimatedFees: null }
  if (!ctx.manualStep) {
    try {
      preview = await ctx.adapter.previewOperation(ctx.credentials, type, {
        externalParcelId:  ctx.parcelId,
        matchedProductSku: ctx.claim.shipment?.matchedProductSku ?? null,
      })
    } catch (err) {
      await onProviderError(vendorId, ctx.provider, err, 'delivery.operation_prepare_failed', { claimId, type })
      return { ok: false, error: ctx.adapter.errorMessage(err, 'read') }
    }
  }
  const reason = extractReturnReason(ctx.claim.mlInput, ctx.claim.description)

  const base = {
    type,
    products:             preview.products,
    preselectedProductId: preview.preselectedProductId,
    defaultFeePayer:      defaultFeePayer(reason),
    ...(preview.recipientRequired ? { recipient: recipientPrefill(ctx.claim, preview.recipientAddress !== false) } : {}),
    ...(ctx.manualStep ? { manualStep: ctx.manualStep } : {}),
    ...(!ctx.manualStep && ctx.adapter.parcelManualSteps?.[type] ? { followUpStep: ctx.adapter.parcelManualSteps[type] } : {}),
    ...(preview.deliveryMode ? { deliveryMode: preview.deliveryMode } : {}),
  }
  const fees = preview.estimatedFees

  switch (type) {
    case 'EXCHANGE':
      return {
        ok: true,
        draft: { ...base, amounts: { VENDOR: 0, CUSTOMER: fees ?? 0 }, amountEditable: true, estimatedFees: fees },
      }
    case 'REFUND': {
      const price = productPriceOf(ctx.claim) ?? 0
      return {
        ok: true,
        draft: { ...base, amounts: { VENDOR: price, CUSTOMER: price }, amountEditable: true, estimatedFees: fees },
      }
    }
    case 'REPAIR_PICKUP':
      return {
        ok: true,
        draft: { ...base, amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: false, estimatedFees: fees },
      }
    case 'REPAIR_RESEND':
      return {
        ok: true,
        draft: { ...base, amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: true, estimatedFees: fees },
      }
  }
}

// ── Catalogue ────────────────────────────────────────────────────────────────

export type CatalogResult = { ok: true; products: CatalogProduct[] } | { ok: false; error: string }

/**
 * Recherche dans le catalogue du marchand chez le transporteur, pour un
 * échange vers un autre produit. Transporteur sans catalogue : aucun résultat.
 */
export async function searchCatalog(vendorId: string, claimId: string, keyword: string): Promise<CatalogResult> {
  const term = keyword.trim().slice(0, 100)
  if (term.length < 2) return { ok: true, products: [] }
  const ctx = await context(vendorId, claimId, 'EXCHANGE')
  if (!ctx.ok) return ctx
  if (!ctx.adapter.searchCatalog) return { ok: true, products: [] }
  try {
    return { ok: true, products: await ctx.adapter.searchCatalog(ctx.credentials, term) }
  } catch (err) {
    await onProviderError(vendorId, ctx.provider, err, 'delivery.catalog_search_failed', { claimId })
    return { ok: false, error: ctx.adapter.errorMessage(err, 'read') }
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
  /** Autre produit, choisi dans le catalogue du transporteur (échange seulement). */
  catalogProduct?: CatalogProduct | null
  /** Quantité (échange) ; 1 par défaut. */
  quantity?: number
  /** Destinataire saisi, quand le transporteur le demande (`OperationDraft.recipient`). */
  recipient?: OperationRecipient | null
  /** Mode de livraison choisi, quand le transporteur le propose (`OperationDraft.deliveryMode`). */
  deliveryMode?: DeliveryMode | null
}

export type CreateOperationResult =
  /** `manual` : étape enregistrée « à faire », rien n'a été créé chez le transporteur. */
  | { ok: true; operationId: string; manual?: true }
  /** `zr` : erreur du transporteur (code historique, conservé pour les appelants). */
  | { ok: false; error: string; code: 'not_allowed' | 'invalid' | 'busy' | 'zr' }

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002'
}

/**
 * Prend le verrou (réclamation, type) : crée la ligne PENDING, ou reprend une
 * ligne FAILED / PENDING abandonnée par une mise à jour conditionnelle. Deux
 * soumissions simultanées : une seule obtient le verrou.
 */
async function acquireSlot(
  provider: DeliveryProvider,
  claimId:  string,
  type:     DeliveryOperationType,
  data:    { amount: number; feePayer: DeliveryFeePayer; createdById: string | null },
  now:     Date,
): Promise<{ id: string } | null> {
  try {
    const row = await prisma.deliveryOperation.create({
      data:   { claimId, provider, type, requestStatus: 'PENDING', ...data },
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
 * Crée l'opération chez le transporteur, une seule fois. Ne lève pas sur une
 * erreur du transporteur ; une erreur de base de données est propagée.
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
  const recipient = cleanRecipient(input.recipient)
  if (recipient === 'invalid') return { ok: false, code: 'invalid', error: 'Destinataire invalide.' }
  const deliveryMode = input.deliveryMode ?? null
  if (deliveryMode !== null && !DELIVERY_MODES.includes(deliveryMode)) {
    return { ok: false, code: 'invalid', error: 'Mode de livraison invalide.' }
  }

  const ctx = await context(vendorId, claimId, type)
  if (!ctx.ok) return { ok: false, code: 'not_allowed', error: ctx.error }
  const { adapter, provider } = ctx

  if (ctx.manualStep) return createManualOperation(input, provider, ctx.manualStep, amount, now)

  // 1-2. Colis d'origine relu et demande construite, avant toute écriture.
  let request: unknown
  try {
    request = await adapter.buildOperation(ctx.credentials, type, {
      externalParcelId:  ctx.parcelId,
      matchedProductSku: ctx.claim.shipment?.matchedProductSku ?? null,
      claimId,
      amount,
      quantity,
      productId:         type === 'EXCHANGE' ? input.productId ?? null : null,
      catalogProduct:    type === 'EXCHANGE' ? input.catalogProduct ?? null : null,
      flowmercePrice:    productPriceOf(ctx.claim),
      feePayer:          input.feePayer,
      recipient,
      deliveryMode,
    })
  } catch (err) {
    if (err instanceof OperationInputError) return { ok: false, code: 'invalid', error: err.message }
    await onProviderError(vendorId, provider, err, 'delivery.operation_prepare_failed', { claimId, type })
    return { ok: false, code: 'zr', error: adapter.errorMessage(err, 'read') }
  }

  // 3. Verrou anti double soumission, AVANT l'appel de création.
  const slot = await acquireSlot(provider, claimId, type, { amount, feePayer: input.feePayer, createdById: input.userId }, now)
  if (!slot) {
    log.info('delivery.operation_busy', { vendorId, claimId, type })
    return { ok: false, code: 'busy', error: 'Cette opération est déjà en cours de création ou déjà créée.' }
  }

  // 4. Création chez le transporteur.
  let result: CreatedOperation
  try {
    result = await adapter.createOperation(ctx.credentials, type, request)
  } catch (err) {
    await onProviderError(vendorId, provider, err, 'delivery.operation_create_failed', { claimId, type, operationId: slot.id })
    const message = adapter.errorMessage(err, 'create')
    await prisma.deliveryOperation.update({
      where: { id: slot.id },
      data:  { requestStatus: 'FAILED', errorMessage: message },
    })
    return { ok: false, code: 'zr', error: message }
  }

  // 5. Enregistrement de ce que le transporteur a créé, et de l'étape
  //    éventuelle laissée ensuite au marchand.
  const parcels  = result.parcels
  const followUp = adapter.parcelManualSteps?.[type] ?? null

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
          ...(followUp ? { manualStep: followUp, manualConfirmedAt: null, manualConfirmedById: null } : {}),
        },
      })
      if (parcels.length > 0) {
        await tx.deliveryParcel.createMany({
          data: parcels.map((p) => ({
            operationId:      slot.id,
            role:             p.role,
            externalParcelId: p.externalParcelId,
            trackingNumber:   p.trackingNumber,
            ...(p.initialState ? { rawStateName: p.initialState } : {}),
          })),
        })
      }
    })
  } catch (err) {
    // Créée chez le transporteur, mais pas enregistrée : la ligne reste PENDING. Les
    // identifiants de colis (pas des données client) permettent de la rattacher.
    log.error('delivery.operation_persist_failed', {
      vendorId, claimId, type, operationId: slot.id,
      parcels: parcels.map((p) => p.externalParcelId),
      err: err instanceof Error ? err.name : 'unknown',
    })
    throw err
  }

  if (parcels.length === 0) log.warn('delivery.operation_untracked', { vendorId, claimId, type, operationId: slot.id })
  log.info('delivery.operation_created', { vendorId, claimId, type, operationId: slot.id })
  return { ok: true, operationId: slot.id }
}

/** Étape manuelle enregistrée « à faire », sous le même verrou (réclamation, type). */
async function createManualOperation(
  input:      CreateOperationInput,
  provider:   DeliveryProvider,
  manualStep: DeliveryManualStep,
  amount:     number,
  now:        Date,
): Promise<CreateOperationResult> {
  const { vendorId, claimId, type } = input
  const slot = await acquireSlot(provider, claimId, type, { amount, feePayer: input.feePayer, createdById: input.userId }, now)
  if (!slot) {
    log.info('delivery.operation_busy', { vendorId, claimId, type })
    return { ok: false, code: 'busy', error: 'Cette opération est déjà en cours de création ou déjà créée.' }
  }
  await prisma.deliveryOperation.update({
    where: { id: slot.id },
    data:  {
      requestStatus: 'CREATED', logisticStatus: 'CREATED', manualStep,
      manualConfirmedAt: null, manualConfirmedById: null, errorMessage: null,
    },
  })
  log.info('delivery.manual_step_created', { vendorId, claimId, type, operationId: slot.id, manualStep })
  return { ok: true, operationId: slot.id, manual: true }
}

// ── Confirmation d'une étape manuelle ────────────────────────────────────────

export type ConfirmManualResult =
  | { ok: true; operationId: string; type: DeliveryOperationType }
  | { ok: false; error: string; code: 'not_allowed' | 'already' }

/**
 * Le marchand confirme avoir fait l'étape (« Remboursement effectué »,
 * « Produit reçu ») : date et utilisateur enregistrés, opération terminée.
 * Une seule fois : la mise à jour est conditionnée à l'absence de confirmation.
 * Ne dépend pas de l'intégration (rien n'est demandé au transporteur).
 */
export async function confirmManualStep(input: {
  vendorId:    string
  userId:      string | null
  claimId:     string
  operationId: string
}): Promise<ConfirmManualResult> {
  const { vendorId, claimId, operationId } = input
  const claim = await loadClaim(vendorId, claimId)
  if (!claim) return { ok: false, code: 'not_allowed', error: 'Réclamation introuvable.' }

  const op = await prisma.deliveryOperation.findUnique({
    where:  { id: operationId },
    select: { id: true, claimId: true, type: true, requestStatus: true, manualStep: true, manualConfirmedAt: true },
  })
  // Isolation : l'opération doit appartenir à CETTE réclamation, donc à ce marchand.
  if (!op || op.claimId !== claim.id || !op.manualStep || op.requestStatus !== 'CREATED') {
    return { ok: false, code: 'not_allowed', error: NOT_ALLOWED }
  }
  const already = { ok: false as const, code: 'already' as const, error: 'Cette étape est déjà confirmée.' }
  if (op.manualConfirmedAt) return already

  const now = new Date()
  const { count } = await prisma.deliveryOperation.updateMany({
    where: { id: op.id, requestStatus: 'CREATED', manualStep: op.manualStep, manualConfirmedAt: null },
    data:  { manualConfirmedAt: now, manualConfirmedById: input.userId, logisticStatus: 'COMPLETED', completedAt: now },
  })
  if (count !== 1) return already

  log.info('delivery.manual_step_confirmed', { vendorId, claimId, type: op.type, operationId: op.id, manualStep: op.manualStep })
  return { ok: true, operationId: op.id, type: op.type }
}
