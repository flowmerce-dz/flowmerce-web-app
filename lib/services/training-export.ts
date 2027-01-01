// lib/services/training-export.ts — Flowmerce
//
// SEUL chemin d'une réclamation vers le jeu de données d'entraînement
// (`/save_claim` du serveur ML). Toute route qui exporte passe par
// `sendClaimForTraining`, qui relit la réclamation en base et vérifie l'accord du
// client : l'appelant ne peut ni le contourner ni fournir ses propres données.
//
// L'analyse d'une réclamation (`/predict`) n'est pas de l'entraînement : elle
// relève de l'accord obligatoire (`dataConsentAt`).

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import {
  buildReclamationInputFromClaim,
  callMLSaveClaim,
  GROUND_TRUTH_SOURCES,
  isGroundTruth,
} from '@/lib/services/ml'

/**
 * Réclamations qui peuvent entrer dans l'entraînement : accord du client, et
 * résolution qui ne vient pas du modèle (C-04). Sert à lister ; l'envoi refait
 * le contrôle.
 */
export const TRAINING_ELIGIBLE_WHERE = {
  dataTrainingConsentAt: { not: null },
  resolutionSource:      { in: [...GROUND_TRUTH_SOURCES] },
} satisfies Prisma.ClaimWhereInput

type Eligibility = { dataTrainingConsentAt: Date | null; resolutionSource: string | null }

export type TrainingRefusal = 'NO_TRAINING_CONSENT' | 'NO_GROUND_TRUTH'

/** Raison pour laquelle la réclamation n'entre pas dans l'entraînement, sinon `null`. */
export function trainingRefusal(claim: Eligibility): TrainingRefusal | null {
  if (!claim.dataTrainingConsentAt) return 'NO_TRAINING_CONSENT'
  if (!isGroundTruth(claim.resolutionSource)) return 'NO_GROUND_TRUTH'
  return null
}

export type TrainingExportResult =
  | { status: 'exported'; message: string }
  | { status: 'refused'; reason: TrainingRefusal | 'CLAIM_NOT_FOUND' | 'NO_ML_DATA' }
  | { status: 'failed'; error: string; timedOut: boolean; httpStatus?: number }

/** Envoie une réclamation au jeu de données et la marque exportée. */
export async function sendClaimForTraining(claimId: string): Promise<TrainingExportResult> {
  const claim = await prisma.claim.findUnique({
    where:  { id: claimId },
    select: {
      id:                    true,
      fraudScore:            true,
      productName:           true,
      orderDate:             true,
      createdAt:             true,
      type:                  true,
      aiDecision:            true,
      resolutionSource:      true,
      dataTrainingConsentAt: true,
      mlInput:               true,
      vendor:                { select: { companyName: true } },
    },
  })
  if (!claim) return { status: 'refused', reason: 'CLAIM_NOT_FOUND' }

  const refusal = trainingRefusal(claim)
  if (refusal) return { status: 'refused', reason: refusal }

  const { mlInput } = claim
  if (!mlInput || typeof mlInput !== 'object' || Array.isArray(mlInput)) {
    return { status: 'refused', reason: 'NO_ML_DATA' }
  }

  const sent = await callMLSaveClaim(buildReclamationInputFromClaim({ ...claim, mlInput }))
  if (!sent.ok) {
    return { status: 'failed', error: sent.error, timedOut: sent.timedOut, httpStatus: sent.status }
  }

  await prisma.claim.update({
    where: { id: claim.id },
    data:  { exportedToML: true, exportedAt: new Date() },
  })
  return { status: 'exported', message: sent.message }
}
