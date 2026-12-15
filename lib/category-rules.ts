// lib/category-rules.ts — Flowmerce
//
// Règle de retour par catégorie. Module pur (aucune dépendance serveur) :
// partagé par la politique de retour, la soumission, la décision ML et la
// décision du vendeur, et testable sans base.

import type { ReturnPolicy } from '@prisma/client';
import { CLAIM_TYPES, type ClaimTypeValue } from '@/lib/constants';

/** Ce dont la règle par catégorie a besoin, et rien de plus. */
export type CategoryPolicy = Pick<ReturnPolicy,
  | 'acceptedTypes'
  | 'exchangeOnlyCategories'
  | 'nonRefundableCategories'
>;

// ─────────────────────────────────────────────────────────────
// Règle par catégorie
//
//   Règle générale     → dans aucune liste            → `acceptedTypes`
//   Échange uniquement → `exchangeOnlyCategories`      → l'échange seul
//   Aucun retour       → `nonRefundableCategories`     → rien (refus)
//
// Les noms de colonnes et le code `NON_REFUNDABLE_CATEGORY` datent d'avant le
// libellé « Aucun retour » ; ils font partie de l'API publique et restent.
// ─────────────────────────────────────────────────────────────
export type CategoryRule = 'GENERAL' | 'EXCHANGE_ONLY' | 'NO_RETURN';

const norm = (s?: string | null) => (s ?? '').toLowerCase().trim();

/** Règle qui s'applique à `category` (insensible à la casse). */
export function categoryRuleOf(
  policy: Pick<CategoryPolicy, 'exchangeOnlyCategories' | 'nonRefundableCategories'> | null | undefined,
  category: string | null | undefined,
): CategoryRule {
  const c = norm(category);
  if (!policy || !c) return 'GENERAL';
  // « Aucun retour » l'emporte si une ancienne politique avait mis la
  // catégorie dans les deux listes : c'est l'ordre historique du contrôle.
  if (policy.nonRefundableCategories.some((x) => norm(x) === c)) return 'NO_RETURN';
  if (policy.exchangeOnlyCategories.some((x) => norm(x) === c)) return 'EXCHANGE_ONLY';
  return 'GENERAL';
}

/**
 * Types de réclamation autorisés pour une catégorie : seul calcul de la règle,
 * partagé par le formulaire, la soumission et la décision.
 *
 * En entrée, la convention reste celle de `acceptedTypes` : vide = aucune
 * restriction. En sortie, la liste est toujours explicite : vide veut dire
 * qu'aucun type n'est autorisé (catégorie « Aucun retour »). Sans politique ou
 * sans catégorie, c'est la règle générale.
 */
export function effectiveAcceptedTypes(
  policy: CategoryPolicy | null | undefined,
  category: string | null | undefined,
): ClaimTypeValue[] {
  const accepted = policy?.acceptedTypes ?? [];
  const base = accepted.length > 0
    ? CLAIM_TYPES.filter((t) => accepted.includes(t))
    : [...CLAIM_TYPES];

  switch (categoryRuleOf(policy, category)) {
    case 'NO_RETURN':     return [];
    case 'EXCHANGE_ONLY': return base.filter((t) => t === 'EXCHANGE');
    case 'GENERAL':       return base;
  }
}

/**
 * Restriction propre à la catégorie, ou `null` quand c'est la règle générale.
 * Permet aux appelants de garder leur chemin actuel (et `acceptedTypes` brut)
 * pour une réclamation sans catégorie ou en règle générale.
 */
export function categoryRestriction(
  policy: CategoryPolicy | null | undefined,
  category: string | null | undefined,
): ClaimTypeValue[] | null {
  return categoryRuleOf(policy, category) === 'GENERAL'
    ? null
    : effectiveAcceptedTypes(policy, category);
}
