// lib/refusal-rules.ts — Flowmerce
//
// Règles des refus à la livraison : motifs, points, partage et durée. Fonctions
// pures : elles partent des refus enregistrés d'un client et d'une date, sans
// aucun compteur. Annuler un refus revient donc à supprimer sa ligne.
//
//   Partage  une boutique voit ses propres refus, et ceux des autres boutiques
//            seulement si le client a donné son accord.
//   Durée    12 mois, relancés par un nouveau signalement (RELAUNCHING). Un refus
//            partagé est relancé par tout refus partagé du client ; ceux d'une
//            boutique le sont aussi, pour son propre score, par tous les siens.
//            Une fois les 12 mois passés, un refus ne revient pas.

import type { RefusalReason } from '@prisma/client'

export type { RefusalReason }

/** Motifs acceptés dans `refusal_reason`. UNSPECIFIED n'en fait pas partie. */
export const REFUSAL_REASONS = [
  'REFUSED_NO_REASON', 'ORDER_DENIED', 'UNREACHABLE', 'DAMAGED', 'WRONG_PRODUCT', 'LATE',
] as const satisfies readonly RefusalReason[]

/** Code reçu par l'API, ou `null` : absent, texte libre, code inconnu. */
export function parseRefusalReason(raw: unknown): (typeof REFUSAL_REASONS)[number] | null {
  return REFUSAL_REASONS.find((code) => code === raw) ?? null
}

const POINTS_PER_REFUSAL = 10

/** Motifs qui rapportent des points. UNREACHABLE : à partir du deuxième seulement. */
const SCORING: ReadonlySet<RefusalReason> = new Set<RefusalReason>(['REFUSED_NO_REASON', 'ORDER_DENIED', 'UNREACHABLE'])

/** Motifs dont un nouveau signalement relance les 12 mois. */
const RELAUNCHING: ReadonlySet<RefusalReason> = new Set<RefusalReason>(['REFUSED_NO_REASON', 'ORDER_DENIED', 'UNREACHABLE'])

export interface Refusal {
  id:             string
  vendorId:       string
  reasonCode:     RefusalReason
  sharingConsent: boolean
  createdAt:      Date
}

export interface RefusalSummary {
  /** Points des refus visibles, avant le plafond (lib/fraud-score.ts). */
  points:    number
  /** Nombre de refus visibles qui rapportent des points. */
  scoring:   number
  /** Boutiques qui ont signalé ces refus-là. */
  vendorIds: Set<string>
}

const ALGIERS_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Algiers', year: 'numeric', month: '2-digit', day: '2-digit',
})

/** Jour du calendrier algérien, `AAAA-MM-JJ` : comparable comme un texte. */
const dayOf = (date: Date): string => ALGIERS_DAY.format(date)

/** Même jour un an plus tard : premier jour où le refus ne compte plus (29 février : le 1er mars). */
const oneYearAfter = (day: string): string => `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`

const byDate = (a: Refusal, b: Refusal): number =>
  a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const isVisibleTo = (refusal: Refusal, vendorId: string): boolean =>
  refusal.vendorId === vendorId || refusal.sharingConsent

/**
 * Ce refus compte-t-il encore pour cette boutique, à cette date ? `refusals` :
 * tous les refus du client connus de l'appelant, du plus ancien au plus récent.
 */
function isCurrent(refusal: Refusal, vendorId: string, refusals: readonly Refusal[], now: Date): boolean {
  const own = refusal.vendorId === vendorId
  let lastDay = oneYearAfter(dayOf(refusal.createdAt))

  for (const other of refusals) {
    if (other.createdAt <= refusal.createdAt || other.createdAt > now || !RELAUNCHING.has(other.reasonCode)) continue
    const relaunches = (own && other.vendorId === vendorId) || (refusal.sharingConsent && other.sharingConsent)
    if (!relaunches) continue
    const day = dayOf(other.createdAt)
    // Plus de 12 mois sans relance : le refus est déjà sorti, il ne revient pas.
    if (day >= lastDay) break
    lastDay = oneYearAfter(day)
  }

  return dayOf(now) < lastDay
}

/** Refus d'un client, vus par une boutique à une date. */
export function summarizeRefusals(refusals: readonly Refusal[], vendorId: string, now: Date): RefusalSummary {
  const visible = refusals.filter((r) => isVisibleTo(r, vendorId) && r.createdAt <= now).sort(byDate)
  const summary: RefusalSummary = { points: 0, scoring: 0, vendorIds: new Set() }
  let unreachable = 0

  for (const refusal of visible) {
    if (!SCORING.has(refusal.reasonCode) || !isCurrent(refusal, vendorId, visible, now)) continue
    if (refusal.reasonCode === 'UNREACHABLE' && ++unreachable === 1) continue
    summary.points += POINTS_PER_REFUSAL
    summary.scoring += 1
    summary.vendorIds.add(refusal.vendorId)
  }

  return summary
}

/**
 * Refus d'un même client à supprimer : ils ne comptent plus pour aucune
 * boutique. Celle qui a signalé est toujours la dernière à les voir, ses propres
 * signalements les relançant en plus des refus partagés.
 *
 * Un refus sorti est gardé tant qu'un refus plus ancien compte encore : il peut
 * être le signalement qui l'a relancé, et sa suppression changerait un score.
 */
export function findExpiredRefusals<T extends Refusal>(refusals: readonly T[], now: Date): T[] {
  const sorted = [...refusals].sort(byDate)
  const current = new Set(sorted.filter((r) => isCurrent(r, r.vendorId, sorted, now)))
  const oldestCurrent = sorted.find((r) => current.has(r))

  return sorted.filter((r) =>
    !current.has(r) && !(oldestCurrent && RELAUNCHING.has(r.reasonCode) && oldestCurrent.createdAt < r.createdAt))
}
