// lib/delivery/shipment-review.ts — Flowmerce
//
// Une réclamation dont le colis n'a pas été vérifié sans réserve chez le
// transporteur n'est jamais approuvée automatiquement (mode AI_AUTO) : elle
// reste en attente d'une décision humaine. « Sans réserve » = statut VERIFIED
// et aucun signalement. Sans colis (marchand sans transporteur), rien ne change.
//
// Même règle pour le « téléphone non vérifié » du portail de retour sans
// compte (`Claim.customerPhoneVerified === false` : le transporteur masque le
// téléphone du colis, le client n'a pas pu être identifié). `null` (canal par
// clé API, réclamations antérieures) et `true` ne changent rien.
//
// Deux appliquants, une seule règle : la décision du modèle
// (lib/services/claim-decision.ts) et l'approbation groupée au passage en
// AI_AUTO (app/api/claims/validation-mode).

import type { ClaimShipmentFlag, ClaimVerificationStatus, Prisma } from '@prisma/client'

export interface ShipmentReviewState {
  verificationStatus: ClaimVerificationStatus
  flags:              readonly ClaimShipmentFlag[]
}

/** Vrai si le colis, ou un téléphone non vérifié, interdit une approbation automatique. */
export function shipmentBlocksAutoApproval(
  shipment:              ShipmentReviewState | null | undefined,
  customerPhoneVerified?: boolean | null,
): boolean {
  if (customerPhoneVerified === false) return true
  if (!shipment) return false
  return shipment.verificationStatus !== 'VERIFIED' || shipment.flags.length > 0
}

/**
 * Même règle, en filtre Prisma : réclamations dont le colis et le téléphone
 * permettent l'approbation automatique. Le téléphone s'écrit `null` OU `true`,
 * jamais `not: false` : en SQL, `NULL <> false` n'est pas vrai, et les
 * réclamations du canal par clé API (null) seraient exclues à tort.
 */
export const AUTO_APPROVABLE_SHIPMENT_WHERE = {
  AND: [
    {
      OR: [
        { shipment: { is: null } },
        { shipment: { is: { verificationStatus: 'VERIFIED', flags: { isEmpty: true } } } },
      ],
    },
    { OR: [{ customerPhoneVerified: null }, { customerPhoneVerified: true }] },
  ],
} satisfies Prisma.ClaimWhereInput
