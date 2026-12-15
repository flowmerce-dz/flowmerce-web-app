// Catégorie produit d'une réclamation, telle que stockée dans `Claim.prediction`
// (JSON, sans migration) :
//
//   prediction.productCategory     catégorie en vigueur — celle que lisent les
//                                  règles par catégorie (décision, recommandation,
//                                  dashboard). Corrigée par le marchand le cas échéant.
//   prediction.categoryCorrection  trace de la correction :
//                                  { declared, corrected, correctedAt, correctedBy }
//                                  `declared` reste la catégorie déclarée par le
//                                  client, même après plusieurs corrections.
//
// `mlInput` (payload envoyé au modèle, base de l'export dataset) n'est jamais
// touché : il reste la donnée déclarée à la soumission.

import { categoryLabel } from '@/lib/vendor-categories'

export type CategoryCorrection = { declared: string; corrected: string }

type PredictionJson = Record<string, unknown> | null | undefined

const nonEmpty = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null

/** Catégorie en vigueur de la réclamation, ou `null` (ancienne réclamation). */
export function claimProductCategory(prediction: PredictionJson): string | null {
  return nonEmpty(prediction?.productCategory)
}

/**
 * Correction effective : la catégorie déclarée et la catégorie corrigée, quand
 * elles diffèrent. `null` sans correction, ou si le marchand est revenu à la
 * catégorie déclarée.
 */
export function claimCategoryCorrection(prediction: PredictionJson): CategoryCorrection | null {
  const trace = prediction?.categoryCorrection
  if (!trace || typeof trace !== 'object') return null
  const declared  = nonEmpty((trace as Record<string, unknown>).declared)
  const corrected = claimProductCategory(prediction)
  if (!declared || !corrected || declared === corrected) return null
  return { declared, corrected }
}

/** « déclarée : Chaussures, corrigée : Vêtements » — libellés français. */
export function categoryCorrectionText(c: CategoryCorrection): string {
  return `déclarée : ${categoryLabel(c.declared)}, corrigée : ${categoryLabel(c.corrected)}`
}
