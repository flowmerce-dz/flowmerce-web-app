// lib/delivery/shipment-review.ts — Flowmerce
//
// Une réclamation dont le colis n'a pas été vérifié sans réserve chez le
// transporteur n'est jamais approuvée automatiquement (mode AI_AUTO) : elle
// reste en attente d'une décision humaine. « Sans réserve » = statut VERIFIED
// et aucun signalement. Sans colis (marchand sans transporteur), rien ne change.
//
// Deux appliquants, une seule règle : la décision du modèle
// (lib/services/claim-decision.ts) et l'approbation groupée au passage en
// AI_AUTO (app/api/claims/validation-mode).

import type { ClaimShipmentFlag, ClaimVerificationStatus, Prisma } from '@prisma/client'

export interface ShipmentReviewState {
  verificationStatus: ClaimVerificationStatus
  flags:              readonly ClaimShipmentFlag[]
}

/** Vrai si le colis interdit une approbation automatique. */
export function shipmentBlocksAutoApproval(shipment: ShipmentReviewState | null | undefined): boolean {
  if (!shipment) return false
  return shipment.verificationStatus !== 'VERIFIED' || shipment.flags.length > 0
}

/** Même règle, en filtre Prisma : réclamations dont le colis permet l'approbation automatique. */
export const AUTO_APPROVABLE_SHIPMENT_WHERE = {
  OR: [
    { shipment: { is: null } },
    { shipment: { is: { verificationStatus: 'VERIFIED', flags: { isEmpty: true } } } },
  ],
} satisfies Prisma.ClaimWhereInput
