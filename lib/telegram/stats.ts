// lib/telegram/stats.ts — Flowmerce
//
// Chiffres du vendeur pour le menu du bot (📊 Résumé) et le résumé du matin.
// Mêmes règles que le tableau de bord : une réclamation refusée d'office
// (hors politique) est masquée au vendeur et n'est jamais comptée.

import type { ReturnReason } from '@/lib/constants'
import { prisma } from '@/lib/prisma'
import { extractReturnReason } from '@/lib/services/product-returns'

/** Algérie : UTC+1 toute l'année, sans heure d'été. */
const ALGIERS_OFFSET_MS = 3_600_000
const DAY_MS            = 86_400_000
/** Lecture plafonnée : au-delà, les motifs et produits portent sur les plus récentes. */
const MAX_ROWS          = 5_000

export type SummaryPeriod = 'd' | 'w' | 'm'

/** Minuit (heure d'Alger) du jour de `date`, en instant UTC. */
export function algiersMidnight(date: Date): Date {
  const local = date.getTime() + ALGIERS_OFFSET_MS
  return new Date(local - (local % DAY_MS) - ALGIERS_OFFSET_MS)
}

/** AAAA-MM-JJ du jour de `date`, heure d'Alger. */
export function algiersDayKey(date: Date): string {
  return new Date(date.getTime() + ALGIERS_OFFSET_MS).toISOString().slice(0, 10)
}

/** Fenêtre de la période et fenêtre précédente de même durée. */
export function periodWindows(period: SummaryPeriod, now = new Date()) {
  const start =
    period === 'd' ? algiersMidnight(now)
    : new Date(now.getTime() - (period === 'w' ? 7 : 30) * DAY_MS)
  const length = now.getTime() - start.getTime()
  return {
    current:  { from: start, to: now },
    previous: { from: new Date(start.getTime() - length), to: start },
  }
}

export interface VendorStats {
  received:   number
  approved:   number
  rejected:   number
  pending:    number
  topReason:  { reason: ReturnReason; count: number } | null
  topProduct: { name: string; count: number } | null
}

function top<T extends string>(values: (T | null)[]): { value: T; count: number } | null {
  const counts = new Map<T, number>()
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best: { value: T; count: number } | null = null
  for (const [value, count] of counts) if (!best || count > best.count) best = { value, count }
  return best
}

export async function vendorStats(vendorId: string, from: Date, to: Date): Promise<VendorStats> {
  const rows = await prisma.claim.findMany({
    where:   { vendorId, policyRejected: false, createdAt: { gte: from, lt: to } },
    select:  { status: true, productName: true, mlInput: true, description: true },
    orderBy: { createdAt: 'desc' },
    take:    MAX_ROWS,
  })

  const reason  = top(rows.map((r) => extractReturnReason(r.mlInput, r.description)))
  // Un produit n'est « le plus retourné » qu'à partir de deux retours.
  const product = top(rows.map((r) => r.productName?.trim() || null))

  return {
    received:   rows.length,
    approved:   rows.filter((r) => r.status === 'APPROVED').length,
    rejected:   rows.filter((r) => r.status === 'REJECTED').length,
    pending:    rows.filter((r) => r.status === 'PENDING' || r.status === 'IN_PROGRESS').length,
    topReason:  reason ? { reason: reason.value, count: reason.count } : null,
    topProduct: product && product.count >= 2 ? { name: product.value, count: product.count } : null,
  }
}

export async function vendorReceivedCount(vendorId: string, from: Date, to: Date): Promise<number> {
  return prisma.claim.count({ where: { vendorId, policyRejected: false, createdAt: { gte: from, lt: to } } })
}

/** Réclamations à traiter aujourd'hui, toutes dates confondues. */
export async function vendorPendingCount(vendorId: string): Promise<number> {
  return prisma.claim.count({
    where: { vendorId, policyRejected: false, status: { in: ['PENDING', 'IN_PROGRESS'] } },
  })
}

/** Évolution en % par rapport à la période précédente ; null si rien à comparer. */
export function trendPercent(current: number, previous: number): number | null {
  if (previous === 0) return null
  return Math.round(((current - previous) / previous) * 100)
}
