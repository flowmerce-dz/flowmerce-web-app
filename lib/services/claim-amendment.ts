// lib/services/claim-amendment.ts — Flowmerce
//
// Correction d'une décision déjà rendue (APPROVED ou REJECTED).
//
// Les statuts APPROVED et REJECTED restent terminaux pour une décision
// ordinaire (machine à états, audit RedStone RS-01) : une réclamation tranchée
// ne bascule plus d'un simple PATCH. Une erreur se corrige par ce circuit
// distinct, ouvert à l'administrateur et au marchand sur ses propres
// réclamations :
//   · motif obligatoire, conservé dans l'historique (ClaimDecisionEvent) ;
//   · verrou optimiste sur le statut ET la résolution lus ;
//   · résolution contrôlée par la demande du client et la politique du vendeur ;
//   · refus d'office par la politique de retour : jamais corrigeable ici.
//
// Partagé par POST /api/claims/[claimId]/amend (marchand ou admin) et
// POST /api/admin/claims/[claimId]/amend (admin).

import { Prisma }               from '@prisma/client'
import { prisma }               from '@/lib/prisma'
import { notifyCustomer }       from '@/lib/services/notification'
import { recordDecisionEvent }  from '@/lib/services/claim-history'
import { checkAdminAmendment }  from '@/lib/claim-transitions'
import { VENDOR_DECISIONS, isVendorDecision } from '@/lib/constants'
import { log }                  from '@/lib/logger'

export type AmendmentActor =
  | { type: 'ADMIN';  id: string }
  /** `vendorId` : boutique de l'utilisateur connecté, lue depuis la session. */
  | { type: 'VENDOR'; id: string; vendorId: string }

export interface AmendmentResult {
  status: number
  body:   Record<string, unknown>
}

export async function amendClaimDecision(input: {
  claimId: string
  actor:   AmendmentActor
  body:    { aiDecision?: unknown; reason?: unknown; notifyCustomer?: unknown }
}): Promise<AmendmentResult> {
  const { claimId, actor, body } = input

  if (!isVendorDecision(body.aiDecision)) {
    return {
      status: 400,
      body:   { error: `Décision invalide. Valeurs acceptées : ${VENDOR_DECISIONS.join(', ')}` },
    }
  }
  const decision = body.aiDecision
  const reason   = typeof body.reason === 'string' ? body.reason : ''
  const notify   = body.notifyCustomer !== false

  const claim = await prisma.claim.findUnique({
    where:  { id: claimId },
    select: {
      id: true, vendorId: true, status: true, aiDecision: true, type: true,
      prediction: true, policyRejected: true,
      customerName: true, customerEmail: true, customerPhone: true, orderId: true,
    },
  })
  if (!claim) {
    return { status: 404, body: { error: 'Réclamation introuvable' } }
  }

  // Un marchand ne corrige que ses propres réclamations.
  if (actor.type === 'VENDOR' && claim.vendorId !== actor.vendorId) {
    return { status: 403, body: { error: 'Accès non autorisé' } }
  }

  // Un refus d'office par la politique reste masqué au vendeur : l'approuver
  // ici créerait une réclamation acceptée qu'il ne verrait jamais.
  if (claim.policyRejected) {
    return {
      status: 409,
      body: {
        error: 'Cette réclamation a été refusée d’office par la politique de retour : elle ne se corrige pas ici.',
        code:  'POLICY_REJECTED',
      },
    }
  }

  const returnPolicy = await prisma.returnPolicy.findUnique({
    where:  { vendorId: claim.vendorId },
    select: { acceptedTypes: true },
  })

  const check = checkAdminAmendment({
    from:            claim.status,
    decision,
    currentDecision: claim.aiDecision,
    reason,
    requestedType:   claim.type,
    acceptedTypes:   returnPolicy?.acceptedTypes,
  })
  if (!check.ok) {
    return { status: check.error.status, body: { error: check.error.message, code: check.error.code } }
  }

  const now  = new Date()
  const note = reason.trim()

  // La décision affichée lit `prediction.override` en priorité : il porte
  // désormais la résolution corrigée, en gardant la recommandation d'origine.
  const prediction = (claim.prediction as Prisma.JsonObject | null) ?? {}
  const previousOverride = prediction.override as Prisma.JsonObject | undefined
  const recommendation   = prediction.recommendation as Prisma.JsonObject | undefined
  const updatedPrediction: Prisma.InputJsonValue = {
    ...prediction,
    aiDecision: decision,
    override: {
      resolution: decision,
      mlDecision: previousOverride?.mlDecision ?? recommendation?.resolution ?? claim.aiDecision,
      note,
      at: now.toISOString(),
      by: actor.id,
    },
  }

  const applied = await prisma.$transaction(async (tx) => {
    // Verrou optimiste : la correction ne s'applique qu'à la décision lue.
    const { count } = await tx.claim.updateMany({
      where: { id: claimId, status: claim.status, aiDecision: claim.aiDecision },
      data: {
        status:           check.to,
        aiDecision:       decision,
        prediction:       updatedPrediction,
        resolutionSource: 'HUMAN',
        resolvedBy:       actor.id,
        resolvedAt:       now,
        // Le label d'entraînement a changé : la réclamation repart à l'export
        // pour que le dataset ML reçoive la décision corrigée.
        exportedToML:     false,
        exportedAt:       null,
      },
    })
    if (count === 0) return false

    await recordDecisionEvent(tx, {
      claimId,
      previousStatus:   claim.status,
      newStatus:        check.to,
      previousDecision: claim.aiDecision,
      newDecision:      decision,
      actorType:        actor.type,
      actor:            actor.id,
      origin:           actor.type === 'ADMIN' ? 'admin_amendment' : 'vendor_amendment',
      reason:           note,
    })
    return true
  })

  if (!applied) {
    return {
      status: 409,
      body: {
        error: 'Cette réclamation vient d’être modifiée par ailleurs. Rechargez la page avant de la corriger.',
        code:  'CONCURRENT_UPDATE',
      },
    }
  }

  // Le motif est une note interne : le client reçoit la nouvelle décision.
  if (notify) {
    notifyCustomer({
      claimId,
      customerName:  claim.customerName,
      customerEmail: claim.customerEmail,
      customerPhone: claim.customerPhone,
      orderId:       claim.orderId,
      status:        check.to,
      aiDecision:    decision,
      claimType:     claim.type,
      note:          null,
    }).catch(err => log.error('claims.amendment_notification_error', { err: String(err) }))
  }

  log.info('claims.decision_amended', {
    claimId,
    from:      claim.status,
    to:        check.to,
    previous:  claim.aiDecision,
    decision,
    by:        actor.id,
    actorType: actor.type,
    notified:  notify,
  })

  return { status: 200, body: { claim: { id: claimId, status: check.to, aiDecision: decision } } }
}
