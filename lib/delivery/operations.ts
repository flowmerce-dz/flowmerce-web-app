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
// (réclamation, type) AVANT l'appel de création, avec sa référence
// déterministe chez le transporteur (`externalReference`). Un second clic
// trouve la ligne et n'appelle pas le transporteur.
//   · Échec certain (refus explicite, 4xx de validation) : FAILED, une
//     nouvelle tentative est permise.
//   · Issue inconnue (délai dépassé, réseau, 5xx, écriture en base échouée
//     après création) : UNKNOWN, aucune relance libre. Une ligne PENDING
//     abandonnée (PENDING_STALE_MS) est traitée de même.
// Avant toute nouvelle tentative, et pour résoudre une issue inconnue
// (`reconcileOperation`), l'opération est cherchée chez le transporteur par
// sa référence : trouvée, elle est rattachée au lieu d'être recréée ;
// introuvable après UNCERTAIN_RECHECK_MS, elle passe en FAILED.
//
// Transporteur sans recherche par référence (`adapter.noOperationLookup`,
// NOEST) : une issue inconnue reste UNKNOWN avec le message du transporteur
// (vérifier dans son espace) ; jamais passée en FAILED ni relancée ici.
//
// Validation séparée (`adapter.validateParcel`, NOEST) : les colis créés sont
// d'abord ENREGISTRÉS, puis validés. Un échec laisse le colis enregistré « à
// valider » ; le marchand relance la validation seule (`retryParcelValidation`).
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
import { createOutcome, DeliveryProviderError, deliveryErrorCode, OperationInputError } from './errors'
import { markDeliveryIntegrationUnverified } from './integrations'
import { carrierLabel } from './carrier-label'
import { DELIVERY_PROVIDER_KEYS, isDeliveryProvider } from './providers'
import { checkRateLimit } from '@/lib/rate-limit'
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

/** Délai au-delà duquel une opération PENDING est tenue pour abandonnée (issue inconnue). */
export const PENDING_STALE_MS = 5 * 60_000

/**
 * Délai minimal entre la dernière tentative et le passage en FAILED d'une
 * opération incertaine introuvable chez le transporteur : laisse le temps à
 * une création encore en cours (ou à l'indexation de sa recherche) d'aboutir.
 */
export const UNCERTAIN_RECHECK_MS = 10 * 60_000

/** Message au marchand pour une issue inconnue. Jamais « Réessayez ». */
export const UNCERTAIN_MESSAGE = 'Statut incertain, vérification en cours.'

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

/**
 * Une opération peut être relancée : échec certain uniquement. Une issue
 * inconnue (UNKNOWN, PENDING abandonnée) passe d'abord par la vérification
 * chez le transporteur (`reconcileOperation`).
 */
export function isRetryable(op: Pick<OperationRow, 'requestStatus'>): boolean {
  return op.requestStatus === 'FAILED'
}

/** Issue inconnue chez le transporteur : UNKNOWN, ou PENDING abandonnée. */
export function isUncertain(op: Pick<OperationRow, 'requestStatus' | 'updatedAt'>, now: Date): boolean {
  if (op.requestStatus === 'UNKNOWN') return true
  return op.requestStatus === 'PENDING' && now.getTime() - op.updatedAt.getTime() > PENDING_STALE_MS
}

export interface EligibilityClaim {
  status:     string
  aiDecision: string | null
  /**
   * Colis d'origine. Seul un colis VERIFIED (appartenance à la commande
   * confirmée chez le transporteur) ouvre les opérations logistiques.
   */
  shipment:   { provider: string; externalParcelId: string | null; verificationStatus: string } | null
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
 * réclamation non approuvée, sans colis connu ou dont le colis n'est pas
 * VERIFIED. Une opération que le
 * transporteur ne prend pas en charge (`capabilities`) n'est jamais proposée.
 * `integrationActive` : intégration du transporteur du colis.
 */
export function availableActions(
  claim:             EligibilityClaim,
  integrationActive: boolean,
): DeliveryOperationType[] {
  if (!integrationActive || claim.status !== 'APPROVED') return []
  const provider = shipmentProvider(claim)
  if (!provider || !claim.shipment?.externalParcelId) return []
  if (claim.shipment.verificationStatus !== 'VERIFIED') return []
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
    return !op || isRetryable(op)
  })
}

// ── Lecture ──────────────────────────────────────────────────────────────────

const CLAIM_SELECT = {
  id: true, vendorId: true, status: true, aiDecision: true, mlInput: true, description: true, prediction: true,
  customerName: true, customerPhone: true,
  shipment: { select: { provider: true, externalParcelId: true, matchedProductSku: true, verificationStatus: true } },
  deliveryOperations: {
    select: { id: true, type: true, requestStatus: true, logisticStatus: true, updatedAt: true, externalReference: true },
  },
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
  | { ok: false; error: string; uncertain?: true }

const NOT_ALLOWED = 'Cette action n’est pas disponible pour cette réclamation.'

async function context(vendorId: string, claimId: string, type: DeliveryOperationType): Promise<Ctx> {
  const claim = await loadClaim(vendorId, claimId)
  if (!claim) return { ok: false, error: 'Réclamation introuvable.' }
  const provider = shipmentProvider(claim)
  const active   = provider ? await isDeliveryIntegrationActive(vendorId, provider) : false
  if (!provider || !availableActions(claim, active).includes(type)) {
    // Issue inconnue : le marchand voit pourquoi rien n'est relancé.
    const op = claim.deliveryOperations.find((o) => o.type === type)
    if (op && isUncertain(op, new Date())) {
      const message = provider ? DELIVERY_ADAPTERS[provider].uncertainMessage?.(op.externalReference) : undefined
      return { ok: false, error: message ?? UNCERTAIN_MESSAGE, uncertain: true }
    }
    return { ok: false, error: NOT_ALLOWED }
  }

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

/**
 * Réparation, étape 1 manuelle chez un transporteur dont le client envoie
 * lui-même le produit : le client est prévenu à l'enregistrement de l'étape.
 */
function customerShipsRepair(
  adapter:    Pick<DeliveryProviderAdapter<unknown>, 'customerShipsRepairPickup'>,
  type:       DeliveryOperationType,
  manualStep: DeliveryManualStep | null,
): boolean {
  return type === 'REPAIR_PICKUP' && manualStep === 'PRODUCT_RECEIVED' && adapter.customerShipsRepairPickup === true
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
  /**
   * Remboursement et renvoi : le marchand choisit le produit du colis
   * d'origine (`products`). Absent : produit réclamé, sans choix.
   */
  productChoice?:       boolean
  /**
   * Étape manuelle « Produit reçu » d'une réparation où le client envoie
   * lui-même le produit (`adapter.customerShipsRepairPickup`) : il en sera
   * prévenu à l'enregistrement.
   */
  customerShips?:       boolean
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
    ...(preview.productChoice ? { productChoice: true } : {}),
    ...(customerShipsRepair(ctx.adapter, type, ctx.manualStep) ? { customerShips: true } : {}),
  }
  const fees = preview.estimatedFees
  // Le transporteur n'encaisse rien (NOEST : échange et renvoi) : montant 0, fixe.
  const locked = preview.amountLocked === true

  switch (type) {
    case 'EXCHANGE':
      if (locked) {
        return { ok: true, draft: { ...base, amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: false, estimatedFees: fees } }
      }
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
        draft: { ...base, amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: !locked, estimatedFees: fees },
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
  /**
   * Produit du colis d'origine (échange ; remboursement et renvoi quand le
   * transporteur le laisse choisir) ; par défaut le produit réclamé.
   */
  productId?: string | null
  /** Autre produit, choisi dans le catalogue du transporteur (échange seulement). */
  catalogProduct?: CatalogProduct | null
  /** Quantité (échange) ; 1 par défaut. */
  quantity?: number
  /** Destinataire saisi, quand le transporteur le demande (`OperationDraft.recipient`). */
  recipient?: OperationRecipient | null
  /** Mode de livraison choisi, quand le transporteur le propose (`OperationDraft.deliveryMode`). */
  deliveryMode?: DeliveryMode | null
  /** Bureau choisi en stop desk, quand le transporteur propose une liste (revérifié par l'adaptateur). */
  stationCode?:  string | null
  /** Commune choisie, quand le transporteur en propose une liste (`deliveryMode.communes`). */
  commune?:      string | null
}

export type CreateOperationResult =
  /**
   * `manual` : étape enregistrée « à faire », rien n'a été créé chez le
   * transporteur. `notifyCustomer` : le client doit être prévenu de ce qu'il
   * a à faire (réparation où il envoie lui-même le produit).
   */
  | { ok: true; operationId: string; manual?: true; notifyCustomer?: true }
  /**
   * `zr` : erreur du transporteur (code historique, conservé pour les appelants).
   * `uncertain` : issue inconnue, l'opération sera vérifiée chez le transporteur.
   */
  | { ok: false; error: string; code: 'not_allowed' | 'invalid' | 'busy' | 'zr' | 'uncertain' }

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002'
}

type Slot =
  | { ok: true; id: string; createdAt: Date; /** Reprise d'une ligne FAILED : chercher l'existant d'abord. */ retry: boolean }
  | { ok: false; uncertain: boolean }

/**
 * Prend le verrou (réclamation, type) : crée la ligne PENDING, ou reprend une
 * ligne FAILED par une mise à jour conditionnelle. Deux soumissions
 * simultanées : une seule obtient le verrou. Une ligne à l'issue inconnue
 * n'est jamais reprise ici (`uncertain`).
 */
async function acquireSlot(
  provider: DeliveryProvider,
  claimId:  string,
  type:     DeliveryOperationType,
  data:    { amount: number; feePayer: DeliveryFeePayer; createdById: string | null; externalReference: string | null },
  now:     Date,
): Promise<Slot> {
  try {
    const row = await prisma.deliveryOperation.create({
      data:   { claimId, provider, type, requestStatus: 'PENDING', ...data },
      select: { id: true, createdAt: true },
    })
    return { ok: true, id: row.id, createdAt: row.createdAt, retry: false }
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
  }
  const existing = await prisma.deliveryOperation.findUnique({
    where:  { claimId_type: { claimId, type } },
    select: { id: true, requestStatus: true, updatedAt: true, createdAt: true },
  })
  if (!existing) return { ok: false, uncertain: false }
  if (!isRetryable(existing)) return { ok: false, uncertain: isUncertain(existing, now) }
  const { count } = await prisma.deliveryOperation.updateMany({
    where: { id: existing.id, requestStatus: existing.requestStatus, updatedAt: existing.updatedAt },
    data:  { ...data, requestStatus: 'PENDING', errorMessage: null, logisticStatus: null },
  })
  return count === 1
    ? { ok: true, id: existing.id, createdAt: existing.createdAt, retry: true }
    : { ok: false, uncertain: false }
}

const BUSY_MESSAGE = 'Cette opération est déjà en cours de création ou déjà créée.'

function busy(vendorId: string, claimId: string, type: DeliveryOperationType, uncertain: boolean): CreateOperationResult {
  log.info('delivery.operation_busy', { vendorId, claimId, type, uncertain })
  return uncertain
    ? { ok: false, code: 'uncertain', error: UNCERTAIN_MESSAGE }
    : { ok: false, code: 'busy', error: BUSY_MESSAGE }
}

/**
 * Rattache ce que le transporteur a créé à la ligne `operationId`, si elle est
 * toujours dans l'état attendu (`from`, et `updatedAt` s'il est donné) : passe
 * en CREATED, colis enregistrés, étape manuelle éventuelle « à faire ». false :
 * la ligne a changé entre-temps (déjà rattachée par un autre processus).
 * Lève sur une erreur de base de données.
 */
async function attachOperation(
  operationId: string,
  from:        { requestStatus: DeliveryOperationRequestStatus; updatedAt?: Date },
  result:      CreatedOperation,
  followUp:    DeliveryManualStep | null,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.deliveryOperation.updateMany({
      where: { id: operationId, requestStatus: from.requestStatus, ...(from.updatedAt ? { updatedAt: from.updatedAt } : {}) },
      data:  {
        requestStatus:  'CREATED',
        logisticStatus: 'CREATED',
        deliveryPrice:  result.deliveryPrice,
        returnPrice:    result.returnPrice,
        errorMessage:   null,
        ...(followUp ? { manualStep: followUp, manualConfirmedAt: null, manualConfirmedById: null } : {}),
      },
    })
    if (count !== 1) return false
    if (result.parcels.length > 0) {
      await tx.deliveryParcel.createMany({
        data: result.parcels.map((p) => ({
          operationId,
          role:             p.role,
          externalParcelId: p.externalParcelId,
          trackingNumber:   p.trackingNumber,
          ...(p.initialState ? { rawStateName: p.initialState } : {}),
        })),
      })
    }
    return true
  })
}

/**
 * Un colis retrouvé est déjà suivi par une AUTRE opération de ce marchand chez
 * ce transporteur : ce n'est pas la nôtre (ex. Ecotrack, dont la référence
 * dépend de la commande : deux réclamations d'une même commande la partagent).
 * Jamais rattaché deux fois.
 */
async function trackedElsewhere(
  operationId: string,
  provider:    DeliveryProvider,
  vendorId:    string,
  result:      CreatedOperation,
): Promise<boolean> {
  for (const p of result.parcels) {
    const other = await prisma.deliveryParcel.findFirst({
      where:  { externalParcelId: p.externalParcelId, operationId: { not: operationId }, operation: { provider, claim: { vendorId } } },
      select: { id: true },
    })
    if (other) return true
  }
  return false
}

/** Passe la ligne en UNKNOWN, au mieux (n'échoue jamais). */
async function markUncertain(operationId: string, from: DeliveryOperationRequestStatus): Promise<void> {
  await prisma.deliveryOperation
    .updateMany({ where: { id: operationId, requestStatus: from }, data: { requestStatus: 'UNKNOWN', errorMessage: UNCERTAIN_MESSAGE } })
    .catch((err: unknown) => {
      log.error('delivery.operation_mark_uncertain_failed', { operationId, err: err instanceof Error ? err.name : 'unknown' })
    })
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
  const stationCode = input.stationCode?.trim() || null
  // Format propre à chaque transporteur (NOEST `16A`, MDM : identifiant de
  // bureau) : seuls la longueur et les caractères sont bornés ici, le bureau
  // est revérifié par l'adaptateur dans sa liste.
  if (stationCode !== null && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(stationCode)) {
    return { ok: false, code: 'invalid', error: 'Bureau invalide.' }
  }
  // Un nom, avec espaces, accents ou apostrophes : l'adaptateur le revérifie
  // dans la liste du transporteur et envoie celui de la liste.
  const commune = input.commune?.trim() || null
  if (commune !== null && (commune.length > 255 || /\p{Cc}/u.test(commune))) {
    return { ok: false, code: 'invalid', error: 'Commune invalide.' }
  }

  const ctx = await context(vendorId, claimId, type)
  if (!ctx.ok) return { ok: false, code: ctx.uncertain ? 'uncertain' : 'not_allowed', error: ctx.error }
  const { adapter, provider } = ctx

  if (ctx.manualStep) {
    return createManualOperation(input, provider, ctx.manualStep, amount, now, customerShipsRepair(adapter, type, ctx.manualStep))
  }

  // 1-2. Colis d'origine relu et demande construite, avant toute écriture.
  let request: unknown
  try {
    request = await adapter.buildOperation(ctx.credentials, type, {
      externalParcelId:  ctx.parcelId,
      matchedProductSku: ctx.claim.shipment?.matchedProductSku ?? null,
      claimId,
      amount,
      quantity,
      // Remboursement et renvoi : le produit choisi par le marchand, quand le
      // transporteur le laisse choisir (`productChoice`) ; les autres l'ignorent.
      productId:         input.productId ?? null,
      catalogProduct:    type === 'EXCHANGE' ? input.catalogProduct ?? null : null,
      flowmercePrice:    productPriceOf(ctx.claim),
      feePayer:          input.feePayer,
      recipient,
      deliveryMode,
      stationCode,
      commune,
    })
  } catch (err) {
    if (err instanceof OperationInputError) return { ok: false, code: 'invalid', error: err.message }
    await onProviderError(vendorId, provider, err, 'delivery.operation_prepare_failed', { claimId, type })
    return { ok: false, code: 'zr', error: adapter.errorMessage(err, 'read') }
  }

  // 3. Verrou anti double soumission, AVANT l'appel de création, avec la
  //    référence qui permettra de retrouver l'opération chez le transporteur.
  const reference = adapter.operationReference(request)
  const slot = await acquireSlot(
    provider, claimId, type,
    { amount, feePayer: input.feePayer, createdById: input.userId, externalReference: reference },
    now,
  )
  if (!slot.ok) return busy(vendorId, claimId, type, slot.uncertain)

  const followUp = adapter.parcelManualSteps?.[type] ?? null
  const logCtx   = { vendorId, claimId, type, operationId: slot.id }

  // 4. Nouvelle tentative : l'opération existe peut-être déjà chez le
  //    transporteur (tentative précédente aboutie à son insu). Trouvée, elle
  //    est rattachée au lieu d'être recréée.
  if (slot.retry) {
    let existing: CreatedOperation | null
    try {
      existing = await adapter.findExistingOperation(ctx.credentials, type, { reference, since: slot.createdAt })
    } catch (err) {
      await onProviderError(vendorId, provider, err, 'delivery.operation_lookup_failed', logCtx)
      const message = err instanceof OperationInputError ? err.message : adapter.errorMessage(err, 'read')
      // Recherche incomplète (ex. Ecotrack pagination tronquée) : on ne peut pas
      // affirmer l'absence → issue inconnue, pas d'échec certain.
      const isIncompleteSearch = err instanceof DeliveryProviderError && err.code === 'search_incomplete'
      const requestStatus = isIncompleteSearch ? 'UNKNOWN' : 'FAILED'
      const errorMessage = isIncompleteSearch ? UNCERTAIN_MESSAGE : message
      await prisma.deliveryOperation.update({ where: { id: slot.id }, data: { requestStatus, errorMessage } })
      return { ok: false, code: isIncompleteSearch ? 'uncertain' : 'zr', error: errorMessage }
    }
    if (existing && (await trackedElsewhere(slot.id, provider, vendorId, existing))) {
      // Celle d'une autre réclamation : la nôtre n'existe pas, elle est créée.
      log.warn('delivery.operation_lookup_foreign', logCtx)
    } else if (existing) {
      return persistCreated(slot.id, existing, followUp, logCtx, 'delivery.operation_attached')
    }
  }

  // 5. Création chez le transporteur.
  let result: CreatedOperation
  try {
    result = await adapter.createOperation(ctx.credentials, type, request)
  } catch (err) {
    await onProviderError(vendorId, provider, err, 'delivery.operation_create_failed', logCtx)
    if (createOutcome(err) === 'unknown') {
      // Peut-être créée chez le transporteur : aucune relance libre.
      const uncertain = adapter.uncertainMessage?.(reference) ?? UNCERTAIN_MESSAGE
      await prisma.deliveryOperation.update({
        where: { id: slot.id },
        data:  { requestStatus: 'UNKNOWN', errorMessage: uncertain },
      })
      log.warn('delivery.operation_uncertain', logCtx)
      return { ok: false, code: 'uncertain', error: uncertain }
    }
    const message = err instanceof OperationInputError ? err.message : adapter.errorMessage(err, 'create')
    await prisma.deliveryOperation.update({
      where: { id: slot.id },
      data:  { requestStatus: 'FAILED', errorMessage: message },
    })
    return { ok: false, code: 'zr', error: message }
  }

  // 6. Enregistrement de ce que le transporteur a créé, et de l'étape
  //    éventuelle laissée ensuite au marchand.
  const persisted = await persistCreated(slot.id, result, followUp, logCtx, 'delivery.operation_created')

  // 7. Validation séparée, APRÈS l'enregistrement (NOEST) : un échec garde le
  //    colis enregistré, la validation sera relancée seule.
  const toValidate = result.parcels.filter((p) => p.awaitingValidation)
  if (persisted.ok && toValidate.length > 0 && adapter.validateParcel) {
    await validateParcels(adapter, ctx.credentials, provider, slot.id, toValidate.map((p) => ({
      externalParcelId: p.externalParcelId,
      trackingNumber:   p.trackingNumber,
      rawStateName:     p.initialState ?? null,
    })), logCtx)
  }
  return persisted
}

/**
 * Valide les colis enregistrés (`adapter.validateParcel`). Succès : état
 * « validé » enregistré (si l'état n'a pas changé entre-temps) et message
 * d'échec effacé. Échec : message sur l'opération, colis gardé tel quel.
 * Renvoie le message d'échec, ou null. Ne lève pas sur une erreur du transporteur.
 */
async function validateParcels(
  adapter:     DeliveryProviderAdapter<unknown>,
  credentials: unknown,
  provider:    DeliveryProvider,
  operationId: string,
  parcels:     ReadonlyArray<{ externalParcelId: string; trackingNumber: string | null; rawStateName: string | null }>,
  logCtx:      { vendorId: string; claimId: string; type: DeliveryOperationType; operationId: string },
): Promise<string | null> {
  for (const p of parcels) {
    let state: string
    try {
      state = await adapter.validateParcel!(credentials, p.externalParcelId)
    } catch (err) {
      await onProviderError(logCtx.vendorId, provider, err, 'delivery.parcel_validation_failed', logCtx)
      const carrier = await carrierLabel(logCtx.vendorId, provider)
      const message = `Colis ${p.trackingNumber ?? p.externalParcelId} créé chez ${carrier} mais pas encore validé : `
        + `${adapter.errorMessage(err, 'read')} Relancez la validation.`
      await prisma.deliveryOperation.updateMany({
        where: { id: operationId, requestStatus: 'CREATED' },
        data:  { errorMessage: message },
      })
      return message
    }
    await prisma.deliveryParcel.updateMany({
      where: { operationId, externalParcelId: p.externalParcelId, rawStateName: p.rawStateName },
      data:  { rawStateName: state },
    })
  }
  await prisma.deliveryOperation.updateMany({
    where: { id: operationId, requestStatus: 'CREATED' },
    data:  { errorMessage: null },
  })
  log.info('delivery.parcel_validated', logCtx)
  return null
}

/**
 * Enregistre l'opération créée (ou retrouvée) chez le transporteur sur la
 * ligne PENDING détenue. Écriture échouée : la ligne passe en UNKNOWN (elle
 * existe chez le transporteur) et sera rattachée par la vérification.
 */
async function persistCreated(
  operationId: string,
  result:      CreatedOperation,
  followUp:    DeliveryManualStep | null,
  logCtx:      { vendorId: string; claimId: string; type: DeliveryOperationType; operationId: string },
  event:       'delivery.operation_created' | 'delivery.operation_attached',
): Promise<CreateOperationResult> {
  let attached: boolean
  try {
    attached = await attachOperation(operationId, { requestStatus: 'PENDING' }, result, followUp)
  } catch (err) {
    // Les identifiants de colis (pas des données client) permettent de la rattacher.
    log.error('delivery.operation_persist_failed', {
      ...logCtx,
      parcels: result.parcels.map((p) => p.externalParcelId),
      err: err instanceof Error ? err.name : 'unknown',
    })
    await markUncertain(operationId, 'PENDING')
    return { ok: false, code: 'uncertain', error: UNCERTAIN_MESSAGE }
  }
  if (!attached) {
    // Ligne reprise entre-temps (ex. vérification concurrente) : rien à écrire.
    log.warn('delivery.operation_attach_skipped', logCtx)
    return { ok: false, code: 'busy', error: BUSY_MESSAGE }
  }
  if (result.parcels.length === 0) log.warn('delivery.operation_untracked', logCtx)
  log.info(event, logCtx)
  return { ok: true, operationId }
}

/** Étape manuelle enregistrée « à faire », sous le même verrou (réclamation, type). */
async function createManualOperation(
  input:      CreateOperationInput,
  provider:   DeliveryProvider,
  manualStep: DeliveryManualStep,
  amount:     number,
  now:        Date,
  notifyCustomer = false,
): Promise<CreateOperationResult> {
  const { vendorId, claimId, type } = input
  const slot = await acquireSlot(
    provider, claimId, type,
    { amount, feePayer: input.feePayer, createdById: input.userId, externalReference: null },
    now,
  )
  if (!slot.ok) return busy(vendorId, claimId, type, slot.uncertain)
  await prisma.deliveryOperation.update({
    where: { id: slot.id },
    data:  {
      requestStatus: 'CREATED', logisticStatus: 'CREATED', manualStep,
      manualConfirmedAt: null, manualConfirmedById: null, errorMessage: null,
    },
  })
  log.info('delivery.manual_step_created', { vendorId, claimId, type, operationId: slot.id, manualStep })
  return { ok: true, operationId: slot.id, manual: true, ...(notifyCustomer ? { notifyCustomer: true as const } : {}) }
}

// ── Vérification des issues inconnues ───────────────────────────────────────

const UNCERTAIN_SELECT = {
  id: true, claimId: true, type: true, provider: true, requestStatus: true,
  createdAt: true, updatedAt: true, externalReference: true,
  claim: { select: { vendorId: true } },
} satisfies Prisma.DeliveryOperationSelect

type UncertainRow = Prisma.DeliveryOperationGetPayload<{ select: typeof UNCERTAIN_SELECT }>

/**
 * `attached` : retrouvée chez le transporteur et rattachée (CREATED) ;
 * `failed` : introuvable après UNCERTAIN_RECHECK_MS, passée en FAILED (une
 * nouvelle tentative cherchera encore l'existant avant de créer) ;
 * `pending` : toujours incertaine (trop tôt, transporteur injoignable,
 * intégration inactive, ou ligne modifiée entre-temps).
 */
export type ReconcileOutcome = 'attached' | 'failed' | 'pending'

/**
 * Résout une opération à l'issue inconnue en la cherchant chez le
 * transporteur par sa référence. Ne crée jamais rien chez lui. Les écritures
 * sont conditionnées à l'état lu : deux vérifications simultanées n'en
 * appliquent qu'une. Lève sur une erreur de base de données.
 */
async function reconcileOperation(op: UncertainRow, now: Date): Promise<ReconcileOutcome> {
  const vendorId = op.claim.vendorId
  const from     = { requestStatus: op.requestStatus, updatedAt: op.updatedAt }
  const logCtx   = { vendorId, claimId: op.claimId, type: op.type, operationId: op.id }
  const settled  = now.getTime() - op.updatedAt.getTime() >= UNCERTAIN_RECHECK_MS

  // Aucune recherche possible (NOEST) : le marchand vérifie lui-même ; jamais
  // passée en FAILED, donc jamais relancée par Flowmerce.
  if (DELIVERY_ADAPTERS[op.provider].noOperationLookup) return 'pending'

  if (op.externalReference) {
    const adapter = DELIVERY_ADAPTERS[op.provider]
    const creds   = await getActiveDeliveryCredentials(vendorId, op.provider)
    if (!creds.ok) return 'pending'
    let found: CreatedOperation | null
    try {
      found = await adapter.findExistingOperation(creds.credentials, op.type, {
        reference: op.externalReference,
        since:     op.createdAt,
      })
    } catch (err) {
      await onProviderError(vendorId, op.provider, err, 'delivery.operation_reconcile_failed', logCtx)
      return 'pending'
    }
    if (found && (await trackedElsewhere(op.id, op.provider, vendorId, found))) {
      log.warn('delivery.operation_lookup_foreign', logCtx)
      found = null
    }
    if (found) {
      const attached = await attachOperation(op.id, from, found, adapter.parcelManualSteps?.[op.type] ?? null)
      if (attached) log.info('delivery.operation_reconciled', { ...logCtx, outcome: 'attached' })
      return attached ? 'attached' : 'pending'
    }
  }
  // Sans référence (ligne antérieure, ou étape manuelle) : rien à chercher ;
  // la nouvelle tentative cherchera l'existant avant de créer.
  if (!settled) return 'pending'

  const carrier = await carrierLabel(vendorId, op.provider)
  const { count } = await prisma.deliveryOperation.updateMany({
    where: { id: op.id, ...from },
    data:  { requestStatus: 'FAILED', errorMessage: `Opération introuvable chez ${carrier} : vous pouvez la relancer.` },
  })
  if (count === 1) log.info('delivery.operation_reconciled', { ...logCtx, outcome: 'failed' })
  return count === 1 ? 'failed' : 'pending'
}

/**
 * Vérifie les opérations incertaines d'une réclamation du marchand (ouverture
 * de la réclamation). Bornée par réclamation. Renvoie les opérations
 * rattachées, à notifier par l'appelant. N'échoue jamais.
 */
export async function reconcileClaimOperations(vendorId: string, claimId: string): Promise<string[]> {
  try {
    const now  = new Date()
    const rows = await prisma.deliveryOperation.findMany({
      where:  { claimId, requestStatus: { in: ['UNKNOWN', 'PENDING'] } },
      select: UNCERTAIN_SELECT,
    })
    // Isolation : le vendorId vient de la session.
    const uncertain = rows.filter((op) => op.claim.vendorId === vendorId && isUncertain(op, now))
    if (uncertain.length === 0) return []
    if (!(await checkRateLimit(`delivery-reconcile:${claimId}`, 10, 10 * 60_000))) return []
    const attached: string[] = []
    for (const op of uncertain) {
      if ((await reconcileOperation(op, now)) === 'attached') attached.push(op.id)
    }
    return attached
  } catch (err) {
    log.error('delivery.reconcile_claim_error', { vendorId, claimId, err: err instanceof Error ? err.name : 'unknown' })
    return []
  }
}

/**
 * Tâche planifiée : vérifie les opérations incertaines, les plus anciennes
 * d'abord, une à une. Renvoie les opérations rattachées, à notifier.
 */
export async function reconcileUncertainOperations(limit = 50): Promise<{ checked: number; attached: string[]; failed: number }> {
  const now  = new Date()
  // Transporteurs sans recherche par référence : rien à vérifier, et leurs
  // lignes ne doivent pas occuper la file des autres.
  const providers = DELIVERY_PROVIDER_KEYS.filter((p) => !DELIVERY_ADAPTERS[p].noOperationLookup)
  const rows = await prisma.deliveryOperation.findMany({
    where:   { requestStatus: { in: ['UNKNOWN', 'PENDING'] }, provider: { in: providers } },
    orderBy: { updatedAt: 'asc' },
    take:    limit,
    select:  UNCERTAIN_SELECT,
  })
  const attached: string[] = []
  let checked = 0
  let failed  = 0
  for (const op of rows) {
    if (!isUncertain(op, now)) continue
    checked++
    try {
      const outcome = await reconcileOperation(op, now)
      if (outcome === 'attached') attached.push(op.id)
      if (outcome === 'failed') failed++
    } catch (err) {
      log.error('delivery.reconcile_error', { operationId: op.id, err: err instanceof Error ? err.name : 'unknown' })
    }
  }
  return { checked, attached, failed }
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

// ── Relance de la validation d'un colis ──────────────────────────────────────

export type RetryValidationResult =
  | { ok: true }
  | { ok: false; error: string; code: 'not_allowed' | 'already' | 'busy' | 'zr' }

/**
 * Le marchand relance la validation des colis d'une opération créés mais pas
 * encore validés (`adapter.parcelAwaitingValidation`, NOEST : « Prêt à
 * expédier »). Ne recrée jamais rien. Une commande déjà validée n'est pas une
 * erreur : deux relances simultanées sont sans effet de bord.
 */
export async function retryParcelValidation(input: {
  vendorId:    string
  claimId:     string
  operationId: string
}): Promise<RetryValidationResult> {
  const { vendorId, claimId, operationId } = input
  const claim = await loadClaim(vendorId, claimId)
  if (!claim) return { ok: false, code: 'not_allowed', error: 'Réclamation introuvable.' }

  const op = await prisma.deliveryOperation.findUnique({
    where:  { id: operationId },
    select: {
      id: true, claimId: true, type: true, provider: true, requestStatus: true,
      parcels: { select: { externalParcelId: true, trackingNumber: true, rawStateName: true } },
    },
  })
  // Isolation : l'opération doit appartenir à CETTE réclamation, donc à ce marchand.
  if (!op || op.claimId !== claim.id || op.requestStatus !== 'CREATED') {
    return { ok: false, code: 'not_allowed', error: NOT_ALLOWED }
  }
  const adapter = DELIVERY_ADAPTERS[op.provider]
  if (!adapter.validateParcel || !adapter.parcelAwaitingValidation) {
    return { ok: false, code: 'not_allowed', error: NOT_ALLOWED }
  }
  const pending = op.parcels.filter((p) => adapter.parcelAwaitingValidation!(p.rawStateName))
  if (pending.length === 0) return { ok: false, code: 'already', error: 'Ce colis est déjà validé.' }

  if (!(await checkRateLimit(`delivery-validate:${op.id}`, 5, 10 * 60_000))) {
    return { ok: false, code: 'busy', error: 'Trop de tentatives. Réessayez dans quelques minutes.' }
  }
  const creds = await getActiveDeliveryCredentials(vendorId, op.provider)
  if (!creds.ok) {
    return {
      ok: false, code: 'not_allowed',
      error: creds.reason === 'unreadable' ? adapter.messages.credentialsUnreadable : NOT_ALLOWED,
    }
  }
  const failure = await validateParcels(
    adapter, creds.credentials, op.provider, op.id, pending,
    { vendorId, claimId, type: op.type, operationId: op.id },
  )
  return failure ? { ok: false, code: 'zr', error: failure } : { ok: true }
}
