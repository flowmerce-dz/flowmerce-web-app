// lib/fraud-score.ts
//
// Réseau anti-fraude inter-vendeurs.
//
// Conception :
//   - Chaque évènement (claim, refusal) est rattaché à un vendeur via vendorId.
//   - Le score combine trois signaux pondérés :
//       • Quantité de claims  (signal local faible)
//       • Quantité de refusals (signal local moyen)
//       • Diversité des vendeurs (signal cross-réseau le plus fort)
//   - Un vendeur isolé ne peut pas pousser le score d'un client au-delà de ~70
//     même en spammant : il faut la confirmation d'autres marchands pour atteindre 100.
//   - Les refusals doivent être rattachés à une transaction réelle (cf.
//     report-refusal/route.ts) ; on ne peut pas signaler un client jamais traité.

import { prisma } from '@/lib/prisma'
import type { CustomerFraudRecord, Prisma, RefusalReport } from '@prisma/client'

export type { CustomerFraudRecord }

// ─────────────────────────────────────────────────────────────
// findFraudRecord — lecture seule.
//
// Pour les appelants qui consultent un historique sans enregistrer d'évènement
// (/api/predict). Créer une ligne à chaque consultation faisait croître sans
// borne une table indexée sur email/téléphone, avec des lignes à email NULL
// impossibles à rattacher à quiconque.
//
// Sans email ni téléphone, il n'y a rien à chercher : on retourne null plutôt
// que de fabriquer un client vierge.
// ─────────────────────────────────────────────────────────────
export async function findFraudRecord(
  email?: string,
  phone?: string,
): Promise<CustomerFraudRecord | null> {
  const normalizedEmail = email?.trim().toLowerCase() || undefined
  const normalizedPhone = phone?.trim() || undefined

  if (normalizedEmail) {
    const byEmail = await prisma.customerFraudRecord.findFirst({
      where: { customerEmail: normalizedEmail },
    })
    if (byEmail) return byEmail
  }

  if (normalizedPhone) {
    return prisma.customerFraudRecord.findFirst({
      where: { customerPhone: normalizedPhone },
    })
  }

  return null
}

// ─────────────────────────────────────────────────────────────
// findOrCreateFraudRecord
// Matching OR : email prioritaire, puis phone, puis création.
// Réservé aux points d'entrée qui enregistrent un évènement réel (ingestion
// d'une réclamation, signalement de refus).
//
// La création est faite sous verrou, par contact : deux évènements simultanés
// d'un client nouveau créaient deux dossiers, et son historique se partageait
// entre les deux.
// ─────────────────────────────────────────────────────────────
export async function findOrCreateFraudRecord(
  email?: string,
  phone?: string,
): Promise<{ record: CustomerFraudRecord; matchedBy: string }> {
  const normalizedEmail = email?.trim().toLowerCase() || undefined
  const normalizedPhone = phone?.trim() || undefined

  const found = await matchFraudRecord(prisma, normalizedEmail, normalizedPhone)
  if (found) return found

  // Toujours l'e-mail avant le téléphone : deux appels ne s'attendent pas l'un l'autre.
  const locks = [
    ...(normalizedEmail ? [`fraud-record:email:${normalizedEmail}`] : []),
    ...(normalizedPhone ? [`fraud-record:phone:${normalizedPhone}`] : []),
  ]

  return prisma.$transaction(async (tx) => {
    for (const lock of locks) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`
    }

    // Relu sous le verrou : un autre appel a pu le créer entre-temps.
    const created = await matchFraudRecord(tx, normalizedEmail, normalizedPhone)
    if (created) return created

    const record = await tx.customerFraudRecord.create({
      data: {
        customerEmail: normalizedEmail ?? null,
        customerPhone: normalizedPhone ?? null,
        matchedBy:     null,
      },
    })
    return { record, matchedBy: 'new' }
  })
}

/** Dossier du client : par e-mail d'abord, puis par téléphone. Contacts déjà normalisés. */
async function matchFraudRecord(
  db: Prisma.TransactionClient,
  email: string | undefined,
  phone: string | undefined,
): Promise<{ record: CustomerFraudRecord; matchedBy: string } | null> {
  if (email) {
    const byEmail = await db.customerFraudRecord.findFirst({ where: { customerEmail: email } })
    if (byEmail) {
      return { record: byEmail, matchedBy: phone && byEmail.customerPhone === phone ? 'both' : 'email' }
    }
  }

  if (phone) {
    const byPhone = await db.customerFraudRecord.findFirst({ where: { customerPhone: phone } })
    if (byPhone) return { record: byPhone, matchedBy: 'phone' }
  }

  return null
}

// ─────────────────────────────────────────────────────────────
// computeFraudScore — formule pondérée
//
// score = claims_local + refusals_local + cross_vendor_confirmation
//   - claims_local       : min(totalClaims × 5, 30)
//   - refusals_local     : min(totalRefusals × 10, 40)
//   - cross_vendor       : min(max(distinctVendors - 1, 0) × 15, 30)
//
// Exemples :
//   • 1 vendeur,  1 claim                 →   5 / 100
//   • 1 vendeur, 10 claims, 10 refusals   →  70 / 100  (plafond local)
//   • 3 vendeurs, 1 claim + 1 refusal/ch  →  75 / 100  (cross-vendor)
//   • 5+ vendeurs                         → 100 / 100  (max)
// ─────────────────────────────────────────────────────────────
export function computeFraudScore(record: CustomerFraudRecord | null): number {
  if (!record) return 0

  const claimComponent   = Math.min(record.totalClaims   * 5,  30)
  const refusalComponent = Math.min(record.totalRefusals * 10, 40)
  const networkComponent = Math.min(
    Math.max((record.distinctVendors ?? 0) - 1, 0) * 15,
    30,
  )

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
  record:   CustomerFraudRecord | null,
  discount: number,
): AdjustedFraudScore {
  const rawScore    = computeFraudScore(record)
  const pastReturns = record?.totalClaims ?? 0
  const safeDiscount = Number.isFinite(discount) && discount > 0 ? discount : 0
  const adjustedPastReturns = Math.max(pastReturns - safeDiscount, 0)

  if (!record || safeDiscount === 0) {
    return { rawScore, adjustedScore: rawScore, pastReturns, adjustedPastReturns: pastReturns }
  }

  return {
    rawScore,
    adjustedScore: computeFraudScore({ ...record, totalClaims: adjustedPastReturns }),
    pastReturns,
    adjustedPastReturns,
  }
}

// ─────────────────────────────────────────────────────────────
// refreshNetworkSignals
// Recompte, pour UN dossier, les vendeurs uniques ayant interagi avec ce client
// (réclamations + refus) et la date de son dernier refus.
//
// Compté depuis les contacts du dossier et les refus qui lui sont rattachés,
// jamais depuis ceux de l'appel : un vendeur qui ne connaît que le téléphone du
// client effacerait les vendeurs qui le connaissent par son e-mail, et un appel
// qui mêle l'e-mail d'un client au téléphone d'un autre lui donnerait ses vendeurs.
// ─────────────────────────────────────────────────────────────
async function refreshNetworkSignals(
  db: Prisma.TransactionClient,
  record: Pick<CustomerFraudRecord, 'id' | 'customerEmail' | 'customerPhone'>,
): Promise<CustomerFraudRecord> {
  const contacts = [
    ...(record.customerEmail ? [{ customerEmail: record.customerEmail }] : []),
    ...(record.customerPhone ? [{ customerPhone: record.customerPhone }] : []),
  ]

  const claims = contacts.length > 0
    ? await db.claim.findMany({
        where:    { OR: contacts },
        select:   { vendorId: true },
        distinct: ['vendorId'],
      })
    : []
  // Du plus récent au plus ancien : la première ligne est le dernier refus.
  const refusals = await db.refusalReport.findMany({
    where:    { OR: [{ fraudRecordId: record.id }, ...contacts] },
    select:   { vendorId: true, createdAt: true },
    orderBy:  { createdAt: 'desc' },
    distinct: ['vendorId'],
  })

  return db.customerFraudRecord.update({
    where: { id: record.id },
    data:  {
      distinctVendors: new Set([...claims, ...refusals].map((row) => row.vendorId)).size,
      lastRefusalAt:   refusals[0]?.createdAt ?? null,
    },
  })
}

// ─────────────────────────────────────────────────────────────
// reportRefusal
// Enregistre un refusal traçable (vendeur signalant connu) et
// met à jour le cache CustomerFraudRecord.
//
// Le signalement, son compteur et le recomptage des vendeurs sont écrits
// ensemble : sans cela, un signalement enregistré mais jamais compté serait
// décompté à son annulation.
//
// Rejeu (commande déjà signalée) : le refus s'étend aux réclamations ouvertes
// depuis le premier signalement, sans rien recompter, et le résultat est celui
// du client signalé la première fois, jamais celui du contact envoyé cette
// fois-ci. Sinon, un rejeu donnerait le score de n'importe quel client.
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
  reason?:        string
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
  const email = input.customerEmail?.trim().toLowerCase() || null
  const phone = input.customerPhone?.trim() || null
  const where = { vendorId_orderId: { vendorId: input.vendorId, orderId: input.orderId } }

  // 1. Commande déjà signalée : rejeu
  const existing = await prisma.refusalReport.findUnique({ where })
  if (existing) return replayedRefusal(existing, input)

  // 2. findOrCreate du record (sert aussi de pivot pour le cache)
  const { record } = await findOrCreateFraudRecord(email ?? undefined, phone ?? undefined)
  const now = new Date()

  // 3. Signalement (unique sur vendorId+orderId), compteur et vendeurs, ensemble.
  //    Le compteur avant le recomptage : il verrouille le dossier, donc deux
  //    signalements simultanés du même client recomptent l'un après l'autre.
  let updated: CustomerFraudRecord
  try {
    updated = await prisma.$transaction(async (tx) => {
      await tx.refusalReport.create({
        data: {
          vendorId:      input.vendorId,
          customerEmail: email,
          customerPhone: phone,
          orderId:       input.orderId,
          claimId:       input.claimId ?? null,
          claimIds:      input.claimIds ?? [],
          reason:        input.reason ?? null,
          fraudRecordId: record.id,
          createdAt:     now,
        },
      })
      await tx.customerFraudRecord.update({
        where: { id: record.id },
        data:  { totalRefusals: { increment: 1 } },
      })
      return refreshNetworkSignals(tx, record)
    })
  } catch (err) {
    if ((err as { code?: string })?.code !== 'P2002') throw err
    // Deux signalements simultanés : l'autre a gagné, celui-ci est un rejeu.
    return replayedRefusal(await prisma.refusalReport.findUniqueOrThrow({ where }), input)
  }

  return {
    alreadyReported: false,
    reportedAt:      now,
    newFraudScore:   computeFraudScore(updated),
    distinctVendors: updated.distinctVendors,
    totalRefusals:   updated.totalRefusals,
  }
}

/** Dossier où un refus a été compté ; à défaut (ancien signalement), celui de son client. */
async function recordOfRefusal(report: RefusalReport): Promise<CustomerFraudRecord | null> {
  if (report.fraudRecordId) {
    return prisma.customerFraudRecord.findUnique({ where: { id: report.fraudRecordId } })
  }

  return findFraudRecord(report.customerEmail ?? undefined, report.customerPhone ?? undefined)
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

  const record = await recordOfRefusal(report)

  return {
    alreadyReported: true,
    reportedAt:      report.createdAt,
    newFraudScore:   computeFraudScore(record),
    distinctVendors: record?.distinctVendors ?? 0,
    totalRefusals:   record?.totalRefusals ?? 0,
  }
}

// ─────────────────────────────────────────────────────────────
// cancelRefusal
// Annule le signalement d'une commande, fait par erreur : la ligne est
// supprimée et le dossier du client recompté, ensemble. Un vendeur n'annule que
// ses propres signalements. Rien à annuler : false, sans erreur (un double clic
// ne décompte qu'une fois).
// ─────────────────────────────────────────────────────────────
export async function cancelRefusal(vendorId: string, orderId: string): Promise<boolean> {
  const report = await prisma.refusalReport.findUnique({
    where: { vendorId_orderId: { vendorId, orderId } },
  })
  if (!report) return false

  const record = await recordOfRefusal(report)

  try {
    await prisma.$transaction(async (tx) => {
      // Lève P2025 si un autre appel vient de l'annuler : rien n'est alors décompté.
      await tx.refusalReport.delete({ where: { id: report.id } })
      if (!record) return

      await tx.customerFraudRecord.updateMany({
        where: { id: record.id, totalRefusals: { gt: 0 } },
        data:  { totalRefusals: { decrement: 1 } },
      })
      await refreshNetworkSignals(tx, record)
    })
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2025') return false
    throw err
  }

  return true
}

// ─────────────────────────────────────────────────────────────
// recomputeNetworkSignals
// Recalcule uniquement la diversité des vendeurs pour un client.
// À appeler après la création d'un Claim (en dehors de la transaction
// principale, car la requête lit Claim qui vient d'être inséré).
//
// Best-effort : si la requête échoue, le score reste sur l'ancienne
// valeur de distinctVendors — pas de quoi bloquer le flow utilisateur.
// ─────────────────────────────────────────────────────────────
export async function recomputeNetworkSignals(
  customerEmail?: string | null,
  customerPhone?: string | null,
): Promise<void> {
  const email = customerEmail?.trim().toLowerCase() || null
  const phone = customerPhone?.trim() || null
  if (!email && !phone) return

  const orFilter: Array<Record<string, string>> = []
  if (email) orFilter.push({ customerEmail: email })
  if (phone) orFilter.push({ customerPhone: phone })

  const records = await prisma.customerFraudRecord.findMany({ where: { OR: orFilter } })
  for (const record of records) await refreshNetworkSignals(prisma, record)
}

// ─────────────────────────────────────────────────────────────
// evaluateFraud
// Combine la recherche du record, le calcul du score et
// la génération du signal d'alerte en une seule opération.
// ─────────────────────────────────────────────────────────────
export interface FraudEvalResult {
  record:             CustomerFraudRecord
  score:              number
  totalClaims:        number
  distinctVendors:    number
  isFraudAlert:       boolean
  fraudSignalMessage: string | null
}

export async function evaluateFraud(
  email: string,
  phone: string | null,
  thresholds?: { scoreThreshold?: number; returnThreshold?: number },
): Promise<FraudEvalResult> {
  const { record } = await findOrCreateFraudRecord(email, phone ?? undefined)
  const score       = computeFraudScore(record)
  const totalClaims = (record.totalClaims ?? 0) + 1   // +1 pour la demande en cours

  const scoreThreshold  = thresholds?.scoreThreshold  ?? 70
  const returnThreshold = thresholds?.returnThreshold ?? 4
  const isFraudAlert    = score > scoreThreshold || totalClaims > returnThreshold

  const fraudSignalMessage: string | null = isFraudAlert
    ? score > scoreThreshold
      ? `⚠️ Signal fraude : score de risque élevé (${score}/100, ${record.distinctVendors} marchands ont interagi). Cette demande est soumise à contrôle renforcé.`
      : `⚠️ Signal fraude : ${totalClaims} retours enregistrés. Un nombre élevé de retours peut entraîner une restriction.`
    : null

  return {
    record,
    score,
    totalClaims,
    distinctVendors: record.distinctVendors,
    isFraudAlert,
    fraudSignalMessage,
  }
}
