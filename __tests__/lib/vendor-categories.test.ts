// Validation partagée des catégories d'un marchand.

import { describe, expect, it } from 'vitest'
import { VENDOR_CATEGORIES } from '@/lib/constants'
import { SUGGESTED_CATEGORIES, vendorCategoriesSchema } from '@/lib/vendor-categories'

describe('vendorCategoriesSchema', () => {
  it('les libellés français couvrent exactement VENDOR_CATEGORIES', () => {
    expect(SUGGESTED_CATEGORIES.map((c) => c.value).sort()).toEqual([...VENDOR_CATEGORIES].sort())
  })

  it('accepte des valeurs connues et retire les doublons', () => {
    expect(vendorCategoriesSchema.parse(['Shoes', 'Books', 'Shoes'])).toEqual(['Shoes', 'Books'])
  })

  it.each([
    ['liste vide', []],
    ['valeur inconnue', ['Shoes', 'fashion']],
    ['libellé français au lieu de la valeur', ['Chaussures']],
    ['pas un tableau', 'Shoes'],
    ['absent', undefined],
  ])('refuse : %s', (_label, input) => {
    expect(vendorCategoriesSchema.safeParse(input).success).toBe(false)
  })
})
