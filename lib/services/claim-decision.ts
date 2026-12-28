// lib/services/claim-decision.ts — Flowmerce
//
// Application de la décision issue d'une prédiction ML, pour une réclamation
// déjà créée.
//
// ─────────────────────────────────────────────────────────────────────────────
// Pourquoi ce module existe (C-05)
// ─────────────────────────────────────────────────────────────────────────────
// La règle métier « un Reject du modèle refuse la réclamation, un Exchange ou un
// Repair l'approuve en mode AI_AUTO » était écrite dans `ingestClaim`, et
// seulement là. Le worker `/api/cron/retry-ml`, qui rejoue les prédictions
// échouées, écrivait `aiDecision`, `aiScore` et `mlFailed=false` — mais jamais
// `status`, et n'envoyait aucune notification. Une réclamation dont l'appel ML
// avait échoué à la soumission restait donc `PENDING` indéfiniment, même après
// une reprise réussie : le résultat métier dépendait de la disponibilité d'un
// service tiers à la seconde près.
//
// Les deux chemins passent désormais par `applyMLDecision` :
//
//   ingestClaim ──┐
//                 ├── applyMLDecision() ── status + aiDecision + notification
//   retry-ml ─────┘
//
// ─────────────────────────────────────────────────────────────────────────────
// Idempotence
// ─────────────────────────────────────────────────────────────────────────────
// Le worker peut repasser sur la même réclamation (relance manuelle, exécutions
// concurrentes du cron, réessai après timeout). La transition de statut est donc
// conditionnelle en base : `updateMany` filtré sur `status: 'PENDING'`. Seul
// l'appel qui a effectivement modifié la ligne (`count === 1`) notifie le
// client. Un second passage ne change rien et n'envoie rien.

import { after } from 'next/server'
import { Prisma, type ReturnPolicy } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { notifyCustomer } from '@/lib/services/notification'
import { checkReturnPolicy } from '@/lib/services/return-policy'
import { categoryRestriction } from '@/lib/category-rules'
import { log } from '@/lib/logger'
import { returnDelayDays } from '@/lib/utils'
import { shipmentBlocksAutoApproval, type ShipmentReviewState } from '@/lib/delivery/shipment-review'
import { TYPE_TO_RESOLUTION, VENDOR_DECISIONS, type AIDecision } from '@/lib/constants'
import type { MLPredictionOutput } from '@/lib/services/ml'
import { recordDecisionEvent } from '@/lib/services/claim-history'

// ─────────────────────────────────────────────────────────────────────────────
// Garde-fous du refus automatique
//
// Un `Reject` du modèle ne refuse la réclamation d'office que s'il est assez
// sûr de lui et que le motif s'y prête. Sinon la réclamation reste PENDING,
// avec la recommandation affichée, et le marchand tranche.
// ─────────────────────────────────────────────────────────────────────────────

/** Confiance minimale du modèle pour qu'un `Reject` refuse automatiquement. */
export const AUTO_REJECT_MIN_CONFIDENCE = 0.70

/** Motifs de retour qui ne sont jamais refusés automatiquement. */
export const NEVER_AUTO_REJECT_REASONS: readonly string[] = [
  'Produit contrefait',
  'Produit défectueux',
]

/** Motif de retour (`Return_Reason`) lu dans le payload ML persisté. */
export function returnReasonOf(mlInput: unknown): string | null {
  if (!mlInput || typeof mlInput !== 'object') return null
  const reason = (mlInput as Record<string, unknown>).Return_Reason
  return typeof reason === 'string' && reason.trim() ? reason.trim() : null
}

// Réclamation telle que les deux appelants savent la fournir.
export interface DecidableClaim {
  id:            string
  vendorId:      string
  status:        'PENDING' | 'APPROVED' | 'REJECTED' | 'IN_PROGRESS'
  type:          'EXCHANGE' | 'REFUND' | 'REPAIR' | null
  orderDate:     Date | null
  /** Date de livraison relevée chez le transporteur : prime sur les deux autres dates pour le délai. */
  deliveredAt?:  Date | null
  /** Date de livraison donnée par la boutique, utilisée sans `deliveredAt`. */
  deliveryDate:  Date | null
  /** Colis vérifié chez le transporteur : avec réserve, aucune approbation automatique. */
  shipment?:     ShipmentReviewState | null
  /** Portail sans compte : false (« téléphone non vérifié »), aucune approbation automatique. */
  customerPhoneVerified?: boolean | null
  prediction:    Prisma.JsonValue | null
  customerName:  string
  customerEmail: string
  customerPhone: string | null
  orderId:       string
  /** Motif de retour (vocabulaire RETURN_REASONS), pour les garde-fous. */
  returnReason?: string | null
}

/** Politique vendeur : ce dont la décision a besoin, et rien de plus. */
type DecisionPolicy = Pick<
  ReturnPolicy,
  'validationMode' | 'maxClaimDays' | 'nonRefundableCategories' | 'exchangeOnlyCategories' | 'acceptedTypes'
>

export interface ApplyMLDecisionOptions {
  /** Politique du vendeur. Chargée par l'appelant s'il l'a déjà en main. */
  returnPolicy?: DecisionPolicy | null
  /** Origine de l'appel — journalisation seulement. */
  origin: 'ingestion' | 'retry'
}

export interface ApplyMLDecisionResult {
  /** Résolution recommandée, ou `null` si aucune n'est autorisée par le vendeur. */
  decision:     AIDecision | null
  aiScore:      number | null
  status:       'PENDING' | 'APPROVED' | 'REJECTED' | 'IN_PROGRESS'
  autoApproved: boolean
  autoRejected: boolean
  /** Faux quand la réclamation avait déjà été tranchée (reprise idempotente). */
  applied:      boolean
  refundEligible: boolean
  recommendation: ResolutionRecommendation
}

// ─────────────────────────────────────────────────────────────────────────────
// Recommandation ≠ classe de score maximal
//
// Le vendeur configure les résolutions qu'il offre (`ReturnPolicy.acceptedTypes`).
// Le modèle, lui, score toutes ses classes sans connaître cette configuration.
// Prendre son argmax tel quel revenait à recommander une résolution que le
// vendeur ne propose pas — une réparation à une boutique qui ne répare pas.
//
//   scores du modèle → résolutions autorisées → filtrage → meilleure autorisée
//
// Deux principes tenus ici :
//
//   1. Le score affiché reste **le score du modèle** pour la résolution retenue.
//      Aucune renormalisation : si le modèle donne 30 % à Refund, la
//      recommandation Refund vaut 30 %, pas 67 % obtenus en redistribuant la
//      masse des classes écartées. Renormaliser laisserait croire à une
//      confiance que le modèle n'a jamais exprimée.
//
//   2. `Reject` n'est pas une résolution offerte, c'est un refus — il n'est donc
//      pas soumis au filtre. Il ne peut pas non plus l'emporter par élimination :
//      il n'est retenu que s'il est la classe de score maximal du modèle, ce qui
//      préserve exactement la règle existante « un Reject du ML refuse la
//      réclamation ». Sans cette réserve, une réclamation que le modèle voulait
//      réparer deviendrait un refus dès que la réparation n'est pas offerte.
// ─────────────────────────────────────────────────────────────────────────────

/** Aucune des résolutions offertes par le vendeur n'est scorée par le modèle. */
export const NO_ALLOWED_RESOLUTION = 'NO_ALLOWED_RESOLUTION' as const

export type ResolutionRecommendation =
  | {
      ok:         true
      resolution: AIDecision
      /** Probabilité du modèle pour cette résolution. Jamais renormalisée. */
      score:      number | null
      /** Classe de score maximal du modèle, avant filtrage. */
      mlTop:      AIDecision
      mlTopScore: number | null
      /** Vrai quand la résolution retenue n'est pas celle de score maximal. */
      filtered:   boolean
      allowed:    string[]
    }
  | {
      ok:         false
      reason:     typeof NO_ALLOWED_RESOLUTION
      mlTop:      AIDecision
      mlTopScore: number | null
      allowed:    string[]
    }

function score(probabilities: Record<string, number>, resolution: string): number | null {
  const v = probabilities[resolution]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * Sélectionne la meilleure résolution parmi celles que le vendeur autorise.
 *
 * `acceptedTypes` vide ou absent = aucune restriction configurée — même
 * convention que `checkReturnPolicy`, qui n'applique la règle qu'à partir d'une
 * liste non vide.
 */
export function selectRecommendation(
  prediction:    MLPredictionOutput,
  acceptedTypes: readonly string[] | null | undefined,
): ResolutionRecommendation {
  // Résolutions offertes par le vendeur, exprimées dans le vocabulaire du
  // modèle. `TYPE_TO_RESOLUTION` est la table déjà utilisée par l'export dataset.
  const configured = acceptedTypes ?? []
  const allowed: string[] = configured.length
    ? toResolutions(configured)
    : [...VENDOR_DECISIONS]

  return selectRecommendationAmong(prediction, allowed)
}

function toResolutions(types: readonly string[]): string[] {
  return types
    .map((t) => TYPE_TO_RESOLUTION[t as keyof typeof TYPE_TO_RESOLUTION] as string | undefined)
    .filter((r): r is string => typeof r === 'string')
}

/**
 * Même arbitrage, sur une liste explicite de résolutions autorisées : vide
 * veut dire qu'aucune ne l'est (seul un `Reject` dominant peut être retenu).
 * Sert aux catégories restreintes, où la liste vient de `effectiveAcceptedTypes`.
 */
export function selectRecommendationAmong(
  prediction: MLPredictionOutput,
  allowed:    string[],
): ResolutionRecommendation {
  const probabilities = prediction.resolution?.probabilities ?? {}
  const mlTop         = prediction.resolution.prediction
  const mlTopScore    = score(probabilities, mlTop)

  // Un refus l'emporte s'il est la classe dominante du modèle — règle inchangée.
  if (mlTop === 'Reject') {
    return {
      ok: true, resolution: 'Reject', score: mlTopScore,
      mlTop, mlTopScore, filtered: false, allowed,
    }
  }

  // Candidats : les classes scorées par le modèle qui sont à la fois autorisées
  // et de vraies résolutions (Reject exclu — il ne gagne pas par élimination).
  const candidates = Object.entries(probabilities)
    .filter(([resolution, p]) =>
      resolution !== 'Reject' &&
      allowed.includes(resolution) &&
      typeof p === 'number' && Number.isFinite(p))
    .sort((a, b) => b[1] - a[1])

  if (candidates.length === 0) {
    return { ok: false, reason: NO_ALLOWED_RESOLUTION, mlTop, mlTopScore, allowed }
  }

  const [resolution, p] = candidates[0]
  return {
    ok:         true,
    resolution: resolution as AIDecision,
    score:      p,
    mlTop,
    mlTopScore,
    filtered:   resolution !== mlTop,
    allowed,
  }
}

/**
 * Recommandation = meilleure résolution parmi celles que le vendeur offre pour
 * la catégorie du produit, et non classe de score maximal du modèle. Sans
 * catégorie, ou en règle générale : `acceptedTypes`, comme avant.
 *
 * Fonction pure : elle relit les probabilités déjà produites par le modèle,
 * sans le rappeler. Sert à l'ingestion, à la reprise et à la correction de
 * catégorie par le marchand.
 */
export function recommendationForCategory(
  prediction:      MLPredictionOutput,
  returnPolicy:    Parameters<typeof categoryRestriction>[0],
  productCategory: string | null | undefined,
): ResolutionRecommendation {
  const restricted = categoryRestriction(returnPolicy, productCategory)
  return restricted
    ? selectRecommendationAmong(prediction, toResolutions(restricted))
    : selectRecommendation(prediction, returnPolicy?.acceptedTypes)
}

/** Bloc `prediction.recommendation` : la trace de l'arbitrage lue par le dashboard. */
export function recommendationRecord(recommendation: ResolutionRecommendation): Prisma.JsonObject {
  return {
    resolution: recommendation.ok ? recommendation.resolution : null,
    score:      recommendation.ok ? recommendation.score : null,
    mlTop:      recommendation.mlTop,
    mlTopScore: recommendation.mlTopScore,
    filtered:   recommendation.ok ? recommendation.filtered : true,
    allowed:    recommendation.allowed,
    ...(recommendation.ok ? {} : { reason: recommendation.reason }),
  }
}

/**
 * Drapeau « remboursement éligible » — informatif pour le vendeur. Il ne
 * modifie ni le statut, ni aiDecision, ni claim.type.
 * Délai compté depuis la livraison relevée chez le transporteur, sinon depuis
 * les dates de la boutique (`returnDelayDays`).
 */
export function isRefundEligible(
  claim:           { type?: string | null; orderDate?: Date | null; deliveryDate?: Date | null; deliveredAt?: Date | null },
  decision:        string | null,
  returnPolicy:    Parameters<typeof checkReturnPolicy>[0],
  productCategory: string | null | undefined,
): boolean {
  const daysToReturn = returnDelayDays(claim)
  return (
    claim.type === 'REFUND' &&
    decision !== 'Reject' &&
    checkReturnPolicy(
      returnPolicy,
      { daysToReturn, productCategory: productCategory ?? undefined, claimType: claim.type ?? undefined },
      { categoryRules: true },
    ).ok
  )
}

/**
 * Écrit la prédiction sur la réclamation, en déduit le statut métier, notifie
 * le client si — et seulement si — cet appel a réellement opéré la transition.
 */
export async function applyMLDecision(
  claim:      DecidableClaim,
  prediction: MLPredictionOutput,
  opts:       ApplyMLDecisionOptions,
): Promise<ApplyMLDecisionResult> {
  // Politique du vendeur **de cette réclamation** : `claim.vendorId` vient de la
  // ligne en base, jamais de l'entrée. Un vendeur ne peut pas voir sa
  // recommandation calculée avec les résolutions autorisées d'un autre.
  const returnPolicy =
    opts.returnPolicy !== undefined
      ? opts.returnPolicy
      : await prisma.returnPolicy.findUnique({ where: { vendorId: claim.vendorId } })

  const existingPrediction = (claim.prediction as Prisma.JsonObject | null) ?? {}
  const productCategory =
    typeof existingPrediction.productCategory === 'string'
      ? existingPrediction.productCategory
      : undefined

  const recommendation = recommendationForCategory(prediction, returnPolicy, productCategory)
  const decision: AIDecision | null = recommendation.ok ? recommendation.resolution : null
  const aiScore = recommendation.ok ? recommendation.score : null

  if (recommendation.ok && recommendation.filtered) {
    log.info('claim_decision.recommendation_filtered', {
      claimId:    claim.id,
      vendorId:   claim.vendorId,
      mlTop:      recommendation.mlTop,
      mlTopScore: recommendation.mlTopScore,
      retenue:    recommendation.resolution,
      score:      recommendation.score,
      allowed:    recommendation.allowed,
    })
  }

  const refundEligible = isRefundEligible(claim, decision, returnPolicy, productCategory)

  // 1. Résultat de la prédiction — toujours écrit, quel que soit le statut.
  //    `resolutionSource: MODEL` : cette décision vient du modèle, elle n'est
  //    pas une vérité terrain (C-04). Sans recommandation exploitable, aucune
  //    décision n'est posée : l'origine reste nulle.
  //
  //    Le bloc `recommendation` conserve la trace de l'arbitrage — classe
  //    dominante du modèle, résolution retenue, résolutions autorisées. C'est ce
  //    que lit le dashboard, et ce qui permet de comprendre après coup pourquoi
  //    la reco affichée n'est pas celle que le modèle a le mieux notée.
  const mergedPrediction: Prisma.JsonObject = {
    ...existingPrediction,
    ...(prediction as unknown as Prisma.JsonObject),
    refundEligible,
    recommendation: recommendationRecord(recommendation),
  }

  await prisma.claim.update({
    where: { id: claim.id },
    data: {
      aiDecision:       decision,
      aiScore,
      mlFailed:         false,
      mlAttempts:       { increment: 1 },
      ...(decision ? { resolutionSource: 'MODEL' as const } : {}),
      prediction:       mergedPrediction as unknown as Prisma.InputJsonValue,
    },
  })

  // 2. Décision métier.
  //    - aucune reco autorisée       → reste PENDING, le vendeur tranche.
  //      Flowmerce n'invente pas une résolution que le vendeur n'offre pas, et
  //      ne retombe pas sur la classe du modèle qu'il a écartée.
  //    - Reject                      → refus, quel que soit le mode de validation,
  //                                    sauf confiance < AUTO_REJECT_MIN_CONFIDENCE ou
  //                                    motif dans NEVER_AUTO_REJECT_REASONS → PENDING
  //    - Exchange/Repair + AI_AUTO   → approbation, sauf demande de remboursement
  //                                    ou colis vérifié avec réserve (statut autre
  //                                    que VERIFIED, ou signalement)
  //    - sinon                       → reste PENDING, le vendeur tranche
  if (!recommendation.ok) {
    log.warn('claim_decision.no_allowed_resolution', {
      claimId:    claim.id,
      vendorId:   claim.vendorId,
      mlTop:      recommendation.mlTop,
      mlTopScore: recommendation.mlTopScore,
      allowed:    recommendation.allowed,
      origin:     opts.origin,
    })
    return {
      decision: null, aiScore: null, status: claim.status,
      autoApproved: false, autoRejected: false, applied: true,
      refundEligible, recommendation,
    }
  }

  // Garde-fous : un Reject peu sûr, ou sur un motif protégé, n'est jamais
  // appliqué d'office. Confiance = probabilité du modèle pour Reject ; si elle
  // est inconnue, on la traite comme insuffisante.
  const rejectConfidence = recommendation.ok
    ? recommendation.score ?? prediction.resolution.confidence ?? null
    : null
  const lowConfidenceReject =
    decision === 'Reject' &&
    (rejectConfidence === null || rejectConfidence < AUTO_REJECT_MIN_CONFIDENCE)
  const protectedReasonReject =
    decision === 'Reject' &&
    !!claim.returnReason &&
    NEVER_AUTO_REJECT_REASONS.includes(claim.returnReason)

  if (lowConfidenceReject || protectedReasonReject) {
    log.info('claim_decision.auto_reject_blocked', {
      claimId:    claim.id,
      vendorId:   claim.vendorId,
      confidence: rejectConfidence,
      reason:     protectedReasonReject ? 'protected_return_reason' : 'low_confidence',
      origin:     opts.origin,
    })
  }

  const autoReject =
    decision === 'Reject' && !lowConfidenceReject && !protectedReasonReject
  // `decision !== 'Reject'` : un refus bloqué par un garde-fou ne doit pas
  // devenir une approbation automatique en mode AI_AUTO.
  const shipmentNeedsReview = shipmentBlocksAutoApproval(claim.shipment, claim.customerPhoneVerified)
  const autoApprove =
    decision !== 'Reject' &&
    returnPolicy?.validationMode === 'AI_AUTO' &&
    claim.type !== 'REFUND' &&
    !shipmentNeedsReview

  if (decision !== 'Reject' && returnPolicy?.validationMode === 'AI_AUTO' && shipmentNeedsReview) {
    log.info('claim_decision.auto_approve_blocked', {
      claimId:  claim.id,
      vendorId: claim.vendorId,
      reason:   claim.customerPhoneVerified === false ? 'phone_unverified' : 'shipment_review',
      origin:   opts.origin,
    })
  }

  if (!autoReject && !autoApprove) {
    log.info('claim_decision.pending', {
      claimId:  claim.id,
      vendorId: claim.vendorId,
      decision,
      origin:   opts.origin,
    })
    return {
      decision, aiScore, status: claim.status,
      autoApproved: false, autoRejected: false, applied: true,
      refundEligible, recommendation,
    }
  }

  const targetStatus = autoReject ? 'REJECTED' : 'APPROVED'
  const marker = autoReject
    ? { autoRejectedAt: new Date().toISOString(), autoRejectedBy: 'ml_decision' }
    : { autoApprovedAt: new Date().toISOString(), autoApprovedBy: 'auto_on_create' }

  // Transition conditionnelle : n'agit que si la réclamation est encore en
  // attente. C'est la garantie d'idempotence — une reprise qui repasse sur une
  // réclamation déjà tranchée ne la modifie pas et ne renotifie pas.
  // L'historique (ClaimDecisionEvent) est écrit dans la même transaction : pas
  // de décision automatique sans trace.
  const count = await prisma.$transaction(async (tx) => {
    const { count } = await tx.claim.updateMany({
      where: { id: claim.id, status: 'PENDING' },
      data: {
        status:      targetStatus,
        processedAt: new Date(),
        prediction:  { ...mergedPrediction, ...marker } as unknown as Prisma.InputJsonValue,
      },
    })
    if (count === 1) {
      await recordDecisionEvent(tx, {
        claimId:          claim.id,
        previousStatus:   'PENDING',
        newStatus:        targetStatus,
        previousDecision: null,
        newDecision:      decision,
        actorType:        'SYSTEM',
        actor:            autoReject ? 'ml_decision' : 'auto_approve',
        origin:           'auto_on_create',
      })
    }
    return count
  })

  if (count === 0) {
    log.info('claim_decision.already_resolved', {
      claimId:  claim.id,
      vendorId: claim.vendorId,
      decision,
      origin:   opts.origin,
    })
    return {
      decision, aiScore, status: claim.status,
      autoApproved: false, autoRejected: false, applied: false,
      refundEligible, recommendation,
    }
  }

  // after() : l'envoi survit à la fin de la réponse (Vercel).
  after(() =>
    notifyCustomer({
      claimId:       claim.id,
      customerName:  claim.customerName,
      customerEmail: claim.customerEmail,
      customerPhone: claim.customerPhone,
      orderId:       claim.orderId,
      status:        targetStatus,
      aiDecision:    decision,
      claimType:     claim.type,
      note:          null,
    }).catch((err) => log.error('claim_decision.notification_error', { err: String(err) })),
  )

  log.info(autoReject ? 'claim_decision.auto_rejected' : 'claim_decision.auto_approved', {
    claimId:  claim.id,
    vendorId: claim.vendorId,
    decision,
    origin:   opts.origin,
  })

  return {
    decision,
    aiScore,
    status:       targetStatus,
    autoApproved: !autoReject,
    autoRejected: autoReject,
    applied:      true,
    refundEligible,
    recommendation,
  }
}
