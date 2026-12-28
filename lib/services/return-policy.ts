import type { ReturnPolicy } from '@prisma/client';
import type { ClaimTypeValue } from '@/lib/constants';
import { categoryLabel } from '@/lib/vendor-categories';
import { categoryRestriction, categoryRuleOf } from '@/lib/category-rules';

type PolicyData = Pick<ReturnPolicy,
  | 'maxClaimDays'
  | 'nonRefundableCategories'
  | 'exchangeOnlyCategories'
  | 'acceptedTypes'
>;

export type PolicyCheckResult =
  | { ok: true;  forceExchange: boolean }
  | { ok: false; code: string; message: string; extra?: Record<string, unknown> };

// ─────────────────────────────────────────────────────────────
// Violations définitives pour une commande donnée : réessayer avec le même
// order_id ne peut pas aboutir (la date de commande et la catégorie produit
// ne changeront pas). Elles peuvent donc être enregistrées en base sans
// risque.
//
// CLAIM_TYPE_NOT_ACCEPTED et EXCHANGE_ONLY_CATEGORY en sont volontairement
// absents : ils se corrigent en changeant `desired_resolution`. Créer une
// réclamation dessus ferait butter le réessai légitime sur la contrainte
// unique (vendorId, orderId).
// ─────────────────────────────────────────────────────────────
export const PERMANENT_POLICY_CODES = [
  'DELAY_EXCEEDED',
  'NON_REFUNDABLE_CATEGORY',
] as const;

export function isPermanentPolicyViolation(code: string): boolean {
  return (PERMANENT_POLICY_CODES as readonly string[]).includes(code);
}

/** Nombre de jours accordé : « 1 jour », « 14 jours ». */
const jours = (n: number) => `${n} jour${n > 1 ? 's' : ''}`;

/**
 * Contrôle d'une demande contre la politique du vendeur.
 *
 * `opts.categoryRules` active la règle « Échange uniquement » (code
 * `EXCHANGE_ONLY_CATEGORY`) et le calcul des types par catégorie. La soumission
 * et la décision l'activent ; `/api/predict` non, parce qu'il passe un type
 * déduit du motif et non choisi par le client : son comportement est inchangé.
 */
export function checkReturnPolicy(
  policy: PolicyData | null,
  input: {
    daysToReturn:     number;
    productCategory?: string;
    claimType?:       string;
  },
  opts: { categoryRules?: boolean } = {},
): PolicyCheckResult {
  if (!policy) return { ok: true, forceExchange: false };

  const { daysToReturn, productCategory, claimType } = input;

  // 1. Fenêtre de rétractation
  if (daysToReturn > policy.maxClaimDays) {
    return {
      ok:      false,
      code:    'DELAY_EXCEEDED',
      message: `Délai de retour dépassé. La politique du vendeur autorise ${jours(policy.maxClaimDays)}, votre demande arrive après ${jours(daysToReturn)}.`,
      extra:   { policy_days: policy.maxClaimDays, days_actual: daysToReturn },
    };
  }

  const rule = categoryRuleOf(policy, productCategory);

  // 2. Catégorie « Aucun retour »
  if (rule === 'NO_RETURN') {
    return {
      ok:      false,
      code:    'NON_REFUNDABLE_CATEGORY',
      message: `La catégorie « ${categoryLabel(productCategory!)} » n'accepte aucun retour selon la politique du vendeur.`,
      extra:   { category: productCategory },
    };
  }

  // 3. Type de réclamation : par catégorie si demandé, sinon règle générale.
  if (claimType) {
    // Règle générale : condition historique, à l'identique (liste vide = tout
    // passe). Seule une catégorie restreinte passe par le calcul par catégorie.
    const restricted = opts.categoryRules ? categoryRestriction(policy, productCategory) : null;
    const refused = restricted
      ? !restricted.includes(claimType as ClaimTypeValue)
      : policy.acceptedTypes.length > 0 &&
        !policy.acceptedTypes.includes(claimType as ReturnPolicy['acceptedTypes'][number]);
    if (refused) {
      if (opts.categoryRules && rule === 'EXCHANGE_ONLY' && claimType !== 'EXCHANGE') {
        return {
          ok:      false,
          code:    'EXCHANGE_ONLY_CATEGORY',
          message: `Pour la catégorie « ${categoryLabel(productCategory!)} », la boutique propose uniquement l'échange. Choisissez « Échange » comme résolution.`,
          extra:   { category: productCategory, allowed_resolutions: ['EXCHANGE'] },
        };
      }
      return {
        ok:      false,
        code:    'CLAIM_TYPE_NOT_ACCEPTED',
        message: `Ce type de réclamation (${claimType}) n'est pas accepté par ce vendeur.`,
      };
    }
  }

  // 4. Information : la catégorie n'admet que l'échange.
  return { ok: true, forceExchange: rule === 'EXCHANGE_ONLY' };
}
