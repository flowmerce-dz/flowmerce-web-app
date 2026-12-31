// lib/services/customer-fraud-score.ts — Flowmerce
//
// Score de fraude d'un client, corrigé des retours qu'un problème produit
// explique (lib/services/product-issues.ts). Unique implémentation, partagée
// par les deux parcours qui évaluent un client :
//   • l'ingestion d'une réclamation (lib/services/claim-ingestion.ts) ;
//   • la consultation /api/predict (app/api/predict/route.ts).
// Pour un même client au même instant, les deux obtiennent le même score.
//
// Le score est celui que voit la boutique `vendorId` : les refus non partagés des
// autres n'y entrent pas (lib/refusal-rules.ts).
//
// Lecture seule : rien n'est écrit ici.

import {
  computeAdjustedFraudScore,
  isKnownCustomer,
  readCustomerActivity,
  type AdjustedFraudScore,
  type CustomerIdentity,
} from '@/lib/fraud-score'
import {
  explainCustomerPastReturns,
  NO_EXPLANATION,
  type PastReturnsExplanation,
} from '@/lib/services/product-issues'
import { log } from '@/lib/logger'

export interface CustomerFraudScore {
  adjusted:    AdjustedFraudScore
  /** Faux : rien de visible pour cette boutique, le score est 0. */
  known:       boolean
  /**
   * Retours expliqués, y compris ceux d'autres boutiques. Réservé aux traces
   * internes : jamais renvoyé tel quel à un vendeur.
   */
  explanation: PastReturnsExplanation
}

/**
 * Lit l'activité du client visible par cette boutique et ses retours précédents
 * expliqués par un problème produit, puis calcule le score ajusté.
 *
 * L'identité est normalisée comme dans les réclamations stockées (e-mail en
 * minuscules, sans espaces) : un appelant qui transmet « Client@Exemple.dz »
 * retrouve les mêmes retours que l'ingestion.
 *
 * Best-effort pour les retours expliqués : si leur lecture échoue, l'erreur est
 * tracée et le score brut est rendu, sans ajustement.
 */
export async function computeCustomerFraudScore(
  identity: CustomerIdentity,
  context:  { origin: 'ingestion' | 'api_predict'; vendorId: string },
): Promise<CustomerFraudScore> {
  const email = identity.email?.trim().toLowerCase() || null
  const phone = identity.phone?.trim() || null

  const activity = await readCustomerActivity({ email, phone }, context.vendorId)

  const explanation = await explainCustomerPastReturns(email, phone).catch((e) => {
    log.error('fraud_score.product_issue_explain_error', {
      origin:   context.origin,
      vendorId: context.vendorId,
      err:      e instanceof Error ? e.name : 'unknown',
    })
    return NO_EXPLANATION
  })

  return {
    adjusted: computeAdjustedFraudScore(activity, explanation.discount),
    known:    isKnownCustomer(activity),
    explanation,
  }
}
