// Correction de la catégorie produit d'une réclamation par le marchand, avant
// toute décision. Les règles par catégorie (Règle générale / Échange
// uniquement / Aucun retour) s'appliquent ensuite avec la catégorie corrigée :
// décision (lib/claim-transitions.ts) et recommandation affichée.
//
// Trace dans `Claim.prediction` (voir lib/claim-category.ts), sans migration.
// La recommandation est recalculée depuis les probabilités déjà produites par
// le modèle — le modèle n'est pas rappelé. Aucun e-mail : le client apprend la
// correction avec la décision.

import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { categoryLabel, isVendorCategory, vendorCategoryList } from '@/lib/vendor-categories'
import { claimProductCategory } from '@/lib/claim-category'
import {
  isRefundEligible,
  recommendationForCategory,
  recommendationRecord,
} from '@/lib/services/claim-decision'
import type { MLPredictionOutput } from '@/lib/services/ml'
import type { VendorCategory } from '@/lib/constants'

const BodySchema = z.object({ category: z.string().trim().min(1).max(50) }).strict()

export type CategoryCorrectionResult = { status: number; body: Record<string, unknown> }

const fail = (status: number, code: string, error: string): CategoryCorrectionResult =>
  ({ status, body: { error, code } })

/** Sortie du modèle stockée dans `prediction` (fusionnée à l'ingestion). */
function storedMLOutput(prediction: Record<string, unknown>): MLPredictionOutput | null {
  const resolution = prediction.resolution as Record<string, unknown> | undefined
  return resolution && typeof resolution.prediction === 'string'
    ? (prediction as unknown as MLPredictionOutput)
    : null
}

export async function correctClaimCategory(input: {
  claimId:  string
  vendorId: string
  actor:    string
  body:     unknown
}): Promise<CategoryCorrectionResult> {
  const parsed = BodySchema.safeParse(input.body)
  if (!parsed.success) {
    return fail(400, 'INVALID_BODY', 'Corps attendu : { "category": "<catégorie>" }, sans autre champ.')
  }
  const category = parsed.data.category
  if (!isVendorCategory(category)) {
    return fail(400, 'CATEGORY_UNKNOWN', `Catégorie inconnue : « ${category} ».`)
  }

  const claim = await prisma.claim.findUnique({
    where:  { id: input.claimId },
    select: {
      id: true, vendorId: true, status: true, policyRejected: true,
      prediction: true, aiDecision: true, aiScore: true, type: true,
      orderDate: true, deliveryDate: true,
      resolutionSource: true,
      shipment: { select: { deliveredAt: true } },
    },
  })
  if (!claim) return fail(404, 'CLAIM_NOT_FOUND', 'Réclamation introuvable.')
  if (claim.vendorId !== input.vendorId) return fail(403, 'FORBIDDEN', 'Accès non autorisé.')

  if (claim.policyRejected) {
    return fail(409, 'CLAIM_POLICY_REJECTED', 'Cette réclamation a été refusée d’office par votre politique de retour : sa catégorie ne se corrige pas.')
  }
  if (claim.status !== 'PENDING') {
    return fail(409, 'CLAIM_NOT_PENDING', 'La catégorie ne se corrige que sur une réclamation en attente, avant toute décision.')
  }

  const vendor = await prisma.vendor.findUnique({
    where:  { id: input.vendorId },
    select: { vendorCategories: true },
  })
  const owned = vendorCategoryList(vendor?.vendorCategories)
  if (owned.length < 2) {
    return fail(400, 'CATEGORY_CORRECTION_UNAVAILABLE', 'La correction de catégorie demande au moins deux catégories dans votre profil.')
  }
  if (!owned.includes(category as VendorCategory)) {
    return fail(400, 'CATEGORY_NOT_SOLD', `Vous ne vendez pas « ${categoryLabel(category)} ». Choisissez une de vos catégories.`)
  }

  const prediction = (claim.prediction as Record<string, unknown> | null) ?? {}
  const current    = claimProductCategory(prediction)
  if (!current) {
    return fail(409, 'CLAIM_WITHOUT_CATEGORY', 'Cette réclamation n’a pas de catégorie enregistrée : il n’y a rien à corriger.')
  }
  if (current === category) {
    return fail(400, 'CATEGORY_UNCHANGED', `La réclamation est déjà dans la catégorie « ${categoryLabel(category)} ».`)
  }

  // La catégorie déclarée par le client est celle de la première correction.
  const previous = prediction.categoryCorrection as Record<string, unknown> | undefined
  const declared = typeof previous?.declared === 'string' ? previous.declared : current

  const returnPolicy = await prisma.returnPolicy.findUnique({ where: { vendorId: claim.vendorId } })

  // Recommandation recalculée pour la nouvelle catégorie, depuis la sortie du
  // modèle déjà stockée. Sans sortie du modèle (ML indisponible), rien à
  // recalculer : la reprise appliquera la catégorie corrigée.
  const ml = storedMLOutput(prediction)
  const recommendation = ml ? recommendationForCategory(ml, returnPolicy, category) : null
  const aiDecision = recommendation ? (recommendation.ok ? recommendation.resolution : null) : claim.aiDecision
  const aiScore    = recommendation ? (recommendation.ok ? recommendation.score : null) : claim.aiScore

  const now = new Date()
  const updatedPrediction: Prisma.JsonObject = {
    ...(prediction as Prisma.JsonObject),
    productCategory: category,
    categoryCorrection: {
      declared,
      corrected:   category,
      correctedAt: now.toISOString(),
      correctedBy: input.actor,
    },
    ...(recommendation
      ? {
          recommendation: recommendationRecord(recommendation),
          refundEligible: isRefundEligible(
            { ...claim, deliveredAt: claim.shipment?.deliveredAt ?? null },
            aiDecision,
            returnPolicy,
            category,
          ),
        }
      : {}),
  }

  // Verrou optimiste : une décision prise entre-temps l'emporte.
  const { count } = await prisma.claim.updateMany({
    where: { id: claim.id, vendorId: input.vendorId, status: 'PENDING', policyRejected: false },
    data:  {
      prediction: updatedPrediction as Prisma.InputJsonValue,
      ...(recommendation
        ? {
            aiDecision,
            aiScore,
            // Aucune décision humaine n'existe encore : l'origine suit la reco.
            resolutionSource: aiDecision ? ('MODEL' as const) : null,
          }
        : {}),
    },
  })
  if (count === 0) {
    return fail(409, 'CONCURRENT_UPDATE', 'Cette réclamation vient d’être modifiée par ailleurs. Rechargez la page.')
  }

  log.info('claims.category_corrected', {
    claimId: claim.id, vendorId: input.vendorId, declared, from: current, to: category,
    aiDecision, recomputed: !!recommendation,
  })

  return {
    status: 200,
    body: {
      claim: {
        id:                 claim.id,
        productCategory:    category,
        categoryCorrection: { declared, corrected: category },
        aiDecision,
      },
    },
  }
}
