// lib/fraud-score.ts
//
// Réseau anti-fraude inter-vendeurs.
//
// Conception :
//   - Le score est calculé POUR une boutique, à partir des évènements
//     enregistrés : /api/predict, l'ingestion d'une réclamation et report-refusal
//     passent tous par `readCustomerActivity`.
//   - Il combine trois signaux pondérés :
//       • Quantité de claims  (signal local faible)
//       • Refus à la livraison visibles par cette boutique (signal local moyen,
//         règles dans lib/refusal-rules.ts)
//       • Diversité des vendeurs (signal cross-réseau le plus fort)
//   - Un vendeur isolé ne peut pas pousser le score d'un client au-delà de ~70
//     même en spammant : il faut la confirmation d'autres marchands pour atteindre 100.
//   - Un refus sans accord du client n'a aucun effet chez une autre boutique : il
//     n'est jamais lu pour elle, et ne crée aucun dossier (un dossier relie un
//     e-mail à un téléphone, ce qui se verrait dans son score).

import type { Prisma, RefusalReport } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { phoneIdentity } from '@/lib/phone'
import {
  contactOf,
  findClaimRecords,
  findClaimVendorIds,
  findVisibleRefusals,
  type CustomerIdentity,
} from '@/lib/customer-lookup'
import { summarizeRefusals, type RefusalReason } from '@/lib/refusal-rules'

export type { CustomerIdentity }

// ─────────────────────────────────────────────────────────────
// readCustomerActivity — lecture seule.
// Ce que cette boutique peut savoir d'un client, à cette date.
// ─────────────────────────────────────────────────────────────
export interface CustomerActivity {
  totalClaims:     number
  /** Points des refus visibles, avant plafond. */
  refusalPoints:   number
  /** Refus visibles qui rapportent des points. */
  totalRefusals:   number
  /** Boutiques avec une réclamation ou un refus ci-dessus. */
  distinctVendors: number
}

export async function readCustomerActivity(
  identity: CustomerIdentity,
  vendorId: string,
  now:      Date = new Date(),
): Promise<CustomerActivity> {
  const contact = contactOf(identity)
  const records = await findClaimRecords(prisma, contact)

  const [claimVendorIds, refusals] = await Promise.all([
    // Contacts des dossiers seulement : un appel qui mêle l'e-mail d'un client au
    // téléphone d'un autre ne lui donne pas les boutiques de ce dernier.
    findClaimVendorIds(records),
    findVisibleRefusals([contact, ...records], vendorId),
  ])
  const summary = summarizeRefusals(refusals, vendorId, now)

  return {
    totalClaims:     records.reduce((sum, r) => sum + r.totalClaims, 0),
    refusalPoints:   summary.points,
    totalRefusals:   summary.scoring,
    distinctVendors: new Set([...claimVendorIds, ...summary.vendorIds]).size,
  }
}

/**
 * Le réseau sait-il quelque chose de ce client ? Sinon il est inconnu pour cette
 * boutique, même si un refus qu'elle ne peut pas voir existe.
 */
export const isKnownCustomer = (activity: CustomerActivity): boolean =>
  activity.totalClaims > 0 || activity.totalRefusals > 0

// ─────────────────────────────────────────────────────────────
// recordClaim
// Compte une réclamation dans le dossier du client, dans la transaction qui la
// crée. Dossier le plus ancien s'il y en a plusieurs.
//
// La création est faite sous verrou, par contact : deux réclamations simultanées
// d'un client nouveau créaient deux dossiers, et son historique se partageait
// entre les deux.
//
// Renvoie l'identifiant du dossier, conservé sur la réclamation.
// ─────────────────────────────────────────────────────────────
export async function recordClaim(tx: Prisma.TransactionClient, identity: CustomerIdentity): Promise<string> {
  const contact = contactOf(identity)
  const now     = new Date()
  let [record]  = await findClaimRecords(tx, contact)

  if (!record) {
    const phone = phoneIdentity(contact.customerPhone)
    // Toujours l'e-mail avant le téléphone : deux appels ne s'attendent pas l'un l'autre.
    const locks = [
      ...(contact.customerEmail ? [`fraud-record:email:${contact.customerEmail}`] : []),
      ...(phone ? [`fraud-record:phone:${phone}`] : []),
    ]
    for (const lock of locks) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`
    }
    // Relu sous le verrou : un autre appel a pu le créer entre-temps.
    ;[record] = await findClaimRecords(tx, contact)
  }

  if (record) {
    await tx.customerFraudRecord.update({
      where: { id: record.id },
      data:  { totalClaims: { increment: 1 }, lastClaimAt: now },
    })
    return record.id
  }
  return (await tx.customerFraudRecord.create({ data: { ...contact, totalClaims: 1, lastClaimAt: now } })).id
}

// ─────────────────────────────────────────────────────────────
// computeFraudScore — formule pondérée
//
// score = claims_local + refusals_local + cross_vendor_confirmation
//   - claims_local       : min(totalClaims × 5, 30)
//   - refusals_local     : min(refusalPoints, 40)
//   - cross_vendor       : min(max(distinctVendors - 1, 0) × 15, 30)
//
// Exemples (refus à 10 points) :
//   • 1 vendeur,  1 claim                 →   5 / 100
//   • 1 vendeur, 10 claims, 10 refus      →  70 / 100  (plafond local)
//   • 3 vendeurs, 1 claim + 1 refus/ch    →  75 / 100  (cross-vendor)
// ─────────────────────────────────────────────────────────────
type ScoredActivity = Pick<CustomerActivity, 'totalClaims' | 'refusalPoints' | 'distinctVendors'>

export function computeFraudScore(activity: ScoredActivity): number {
  const claimComponent   = Math.min(activity.totalClaims * 5, 30)
  const refusalComponent = Math.min(activity.refusalPoints, 40)
  const networkComponent = Math.min(Math.max(activity.distinctVendors - 1, 0) * 15, 30)

  return Math.min(claimComponent + refusalComponent + networkComponent, 100)
}

// ─────────────────────────────────────────────────────────────
// computeAdjustedFraudScore
//
// Variante de computeFraudScore qui ne compte pas — ou compte à moitié — les
// retours précédents expliqués par un problème collectif sur un produit
// (lib/services/product-issues.ts). `discount` est ce nombre de retours,
// pondéré par la confiance de la détection.
//
// Seule la composante « nombre de retours » est corrigée : les refus signalés
// par les marchands et la diversité des vendeurs sont des signaux indépendants
// du produit, ils restent intacts. Le compteur stocké (`totalClaims`) n'est pas
// modifié : l'ajustement est recalculé à chaque évaluation, il suit donc
// l'apparition — ou la disparition — d'un problème collectif.
// ─────────────────────────────────────────────────────────────
export interface AdjustedFraudScore {
  rawScore:            number
  adjustedScore:       number
  pastReturns:         number
  adjustedPastReturns: number
}

export function computeAdjustedFraudScore(
  activity: ScoredActivity,
  discount: number,
): AdjustedFraudScore {
  const pastReturns  = activity.totalClaims
  const safeDiscount = Number.isFinite(discount) && discount > 0 ? discount : 0
  const adjustedPastReturns = Math.max(pastReturns - safeDiscount, 0)

  return {
    rawScore:      computeFraudScore(activity),
    adjustedScore: computeFraudScore({ ...activity, totalClaims: adjustedPastReturns }),
    pastReturns,
    adjustedPastReturns,
  }
}

// ─────────────────────────────────────────────────────────────
// reportRefusal
// Enregistre un refus traçable (vendeur signalant connu). Aucun compteur : le
// score est recalculé depuis les refus enregistrés, à chaque lecture.
//
// Rejeu (commande déjà signalée) : le refus s'étend aux réclamations ouvertes
// depuis le premier signalement. Son motif et son accord ne changent pas — il
// faut annuler, puis signaler à nouveau — et le résultat est celui du client
// signalé la première fois, jamais celui du contact envoyé cette fois-ci. Sinon,
// un rejeu donnerait le score de n'importe quel client.
//
// Le caller est responsable de vérifier que la transaction
// (orderId) appartient bien au vendeur signalant (cf. route.ts).
// ─────────────────────────────────────────────────────────────
export interface ReportRefusalInput {
  vendorId:       string
  customerEmail?: string
  customerPhone?: string
  orderId:        string
  /** Plus ancienne réclamation de la commande. */
  claimId?:       string
  /** Toutes les réclamations de la commande, dans un ordre stable. */
  claimIds?:      string[]
  reasonCode:     RefusalReason
  /** Ignoré pour un motif non précisé : ce refus n'est jamais partagé. */
  sharingConsent: boolean
}

export interface ReportRefusalResult {
  alreadyReported: boolean
  /** Date du signalement : celle du premier pour un rejeu. */
  reportedAt:      Date
  newFraudScore:   number
  distinctVendors: number
  totalRefusals:   number
}

export async function reportRefusal(
  input: ReportRefusalInput,
): Promise<ReportRefusalResult> {
  const where = { vendorId_orderId: { vendorId: input.vendorId, orderId: input.orderId } }

  const existing = await prisma.refusalReport.findUnique({ where })
  if (existing) return replayedRefusal(existing, input)

  let report: RefusalReport
  try {
    report = await prisma.refusalReport.create({
      data: {
        ...contactOf({ email: input.customerEmail, phone: input.customerPhone }),
        vendorId:       input.vendorId,
        orderId:        input.orderId,
        claimId:        input.claimId ?? null,
        claimIds:       input.claimIds ?? [],
        reasonCode:     input.reasonCode,
        sharingConsent: input.reasonCode !== 'UNSPECIFIED' && input.sharingConsent,
        createdAt:      new Date(),
      },
    })
  } catch (err) {
    if ((err as { code?: string })?.code !== 'P2002') throw err
    // Deux signalements simultanés : l'autre a gagné, celui-ci est un rejeu.
    return replayedRefusal(await prisma.refusalReport.findUniqueOrThrow({ where }), input)
  }

  return refusalResult(report, false)
}

async function replayedRefusal(
  report: RefusalReport,
  input:  Pick<ReportRefusalInput, 'claimId' | 'claimIds'>,
): Promise<ReportRefusalResult> {
  if (input.claimIds?.length) {
    await prisma.refusalReport.update({
      where: { vendorId_orderId: { vendorId: report.vendorId, orderId: report.orderId } },
      data:  { claimId: input.claimId ?? null, claimIds: input.claimIds },
    })
  }

  return refusalResult(report, true)
}

/** Score du client signalé, tel que le voit la boutique qui signale. */
async function refusalResult(report: RefusalReport, alreadyReported: boolean): Promise<ReportRefusalResult> {
  const activity = await readCustomerActivity(
    { email: report.customerEmail, phone: report.customerPhone },
    report.vendorId,
  )

  return {
    alreadyReported,
    reportedAt:      report.createdAt,
    newFraudScore:   computeFraudScore(activity),
    distinctVendors: activity.distinctVendors,
    totalRefusals:   activity.totalRefusals,
  }
}

// ─────────────────────────────────────────────────────────────
// cancelRefusal
// Annule le signalement d'une commande, fait par erreur : la ligne est
// supprimée, donc le refus et la relance qu'il apportait ne comptent plus pour
// personne. Un vendeur n'annule que ses propres signalements. Rien à annuler :
// false, sans erreur.
// ─────────────────────────────────────────────────────────────
export async function cancelRefusal(vendorId: string, orderId: string): Promise<boolean> {
  const { count } = await prisma.refusalReport.deleteMany({ where: { vendorId, orderId } })
  return count > 0
}
