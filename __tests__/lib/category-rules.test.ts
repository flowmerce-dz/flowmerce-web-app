// Règle de retour par catégorie : une seule fonction dit quels types sont
// autorisés pour une catégorie donnée, et tous les écrans et services s'y fient.
import { describe, it, expect } from 'vitest'
import {
  categoryRestriction,
  categoryRuleOf,
  effectiveAcceptedTypes,
  type CategoryPolicy,
} from '@/lib/category-rules'
import { checkReturnPolicy } from '@/lib/services/return-policy'

function policy(overrides: Partial<CategoryPolicy> = {}): CategoryPolicy {
  return {
    acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
    exchangeOnlyCategories:  ['Shoes'],
    nonRefundableCategories: ['Food'],
    ...overrides,
  }
}

describe('effectiveAcceptedTypes', () => {
  it('règle générale : les types acceptés par la boutique', () => {
    expect(effectiveAcceptedTypes(policy(), 'Clothing')).toEqual(['EXCHANGE', 'REFUND', 'REPAIR'])
    expect(effectiveAcceptedTypes(policy({ acceptedTypes: ['REFUND', 'EXCHANGE'] }), 'Clothing'))
      .toEqual(['EXCHANGE', 'REFUND'])
  })

  it('échange uniquement : seul l’échange reste', () => {
    expect(effectiveAcceptedTypes(policy(), 'Shoes')).toEqual(['EXCHANGE'])
  })

  it('aucun retour : aucun type', () => {
    expect(effectiveAcceptedTypes(policy(), 'Food')).toEqual([])
  })

  it('acceptedTypes vide = aucune restriction, y compris pour une catégorie en échange uniquement', () => {
    const p = policy({ acceptedTypes: [] })
    expect(effectiveAcceptedTypes(p, 'Clothing')).toEqual(['EXCHANGE', 'REFUND', 'REPAIR'])
    expect(effectiveAcceptedTypes(p, 'Shoes')).toEqual(['EXCHANGE'])
  })

  it('échange uniquement sans échange accepté : aucun type (configuration refusée à l’enregistrement)', () => {
    expect(effectiveAcceptedTypes(policy({ acceptedTypes: ['REFUND'] }), 'Shoes')).toEqual([])
  })

  it('politique absente : tous les types', () => {
    expect(effectiveAcceptedTypes(null, 'Shoes')).toEqual(['EXCHANGE', 'REFUND', 'REPAIR'])
    expect(effectiveAcceptedTypes(undefined, null)).toEqual(['EXCHANGE', 'REFUND', 'REPAIR'])
  })

  it('catégorie absente : la règle générale', () => {
    expect(effectiveAcceptedTypes(policy({ acceptedTypes: ['EXCHANGE'] }), null)).toEqual(['EXCHANGE'])
    expect(effectiveAcceptedTypes(policy(), undefined)).toEqual(['EXCHANGE', 'REFUND', 'REPAIR'])
    expect(effectiveAcceptedTypes(policy(), '')).toEqual(['EXCHANGE', 'REFUND', 'REPAIR'])
  })

  it('ignore la casse de la catégorie', () => {
    expect(effectiveAcceptedTypes(policy(), 'shoes')).toEqual(['EXCHANGE'])
  })
})

describe('categoryRuleOf / categoryRestriction', () => {
  it('« Aucun retour » prime si une catégorie figure dans les deux listes', () => {
    const p = policy({ exchangeOnlyCategories: ['Food'], nonRefundableCategories: ['Food'] })
    expect(categoryRuleOf(p, 'Food')).toBe('NO_RETURN')
  })

  it('pas de restriction pour la règle générale, une catégorie absente ou une politique absente', () => {
    expect(categoryRestriction(policy(), 'Clothing')).toBeNull()
    expect(categoryRestriction(policy(), null)).toBeNull()
    expect(categoryRestriction(null, 'Shoes')).toBeNull()
  })

  it('restriction explicite pour les deux règles particulières', () => {
    expect(categoryRestriction(policy(), 'Shoes')).toEqual(['EXCHANGE'])
    expect(categoryRestriction(policy(), 'Food')).toEqual([])
  })
})

describe('checkReturnPolicy — règles par catégorie', () => {
  const base = { daysToReturn: 2 }
  const full = () => ({ ...policy(), maxClaimDays: 14 })

  it('échange uniquement + remboursement : code dédié et libellé français', () => {
    const r = checkReturnPolicy(
      full(),
      { ...base, productCategory: 'Shoes', claimType: 'REFUND' },
      { categoryRules: true },
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('EXCHANGE_ONLY_CATEGORY')
    expect(r.message).toContain('« Chaussures »')
    expect(r.extra).toEqual({ category: 'Shoes', allowed_resolutions: ['EXCHANGE'] })
  })

  it('échange uniquement + échange : accepté', () => {
    const r = checkReturnPolicy(
      full(),
      { ...base, productCategory: 'Shoes', claimType: 'EXCHANGE' },
      { categoryRules: true },
    )
    expect(r.ok).toBe(true)
  })

  it('aucun retour : refusé quel que soit le type demandé, message en français', () => {
    for (const claimType of ['EXCHANGE', 'REFUND', 'REPAIR'] as const) {
      const r = checkReturnPolicy(
        full(),
        { ...base, productCategory: 'Food', claimType },
        { categoryRules: true },
      )
      expect(r.ok).toBe(false)
      if (r.ok) continue
      expect(r.code).toBe('NON_REFUNDABLE_CATEGORY')
      expect(r.message).toContain('« Alimentation »')
      expect(r.message).toContain('aucun retour')
    }
  })

  it('sans l’option categoryRules, l’échange uniquement n’est pas appliqué (comportement historique)', () => {
    const r = checkReturnPolicy(full(), { ...base, productCategory: 'Shoes', claimType: 'REFUND' })
    expect(r.ok).toBe(true)
  })
})
