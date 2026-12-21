// Champ « Catégorie du produit » du formulaire de retour : il n'existe que pour
// un marchand qui vend au moins deux catégories, et ne propose que les siennes.
import { describe, it, expect } from 'vitest'
import {
  allFields,
  buildReturnForm,
  PRODUCT_CATEGORY_FIELD_ID,
  RETURN_FORM_MIN_COMPATIBLE_VERSION,
  RETURN_FORM_VERSION,
} from '@/lib/services/return-form-builder'

function vendorWith(vendorCategories: string[] | null) {
  return { companyName: 'Caba Store', website: null, vendorCategories }
}

const categoryField = (cats: string[] | null) =>
  allFields(buildReturnForm(vendorWith(cats), null)).find((f) => f.id === PRODUCT_CATEGORY_FIELD_ID)

describe('formulaire — champ product_category', () => {
  it('absent sans catégorie (ancien compte)', () => {
    expect(categoryField([])).toBeUndefined()
    expect(categoryField(null)).toBeUndefined()
  })

  it('absent avec une seule catégorie : elle est prise automatiquement', () => {
    expect(categoryField(['Shoes'])).toBeUndefined()
  })

  it('présent, exigé et rempli par le client à partir de deux catégories', () => {
    const field = categoryField(['Shoes', 'Clothing'])
    expect(field).toMatchObject({
      type:     'select',
      required: true,
      source:   'customer',
      label:    'Catégorie du produit',
    })
  })

  it('ne propose que les catégories du marchand, en français', () => {
    const field = categoryField(['Shoes', 'Clothing'])
    expect(field?.type).toBe('select')
    if (field?.type !== 'select') return
    expect(field.options).toEqual([
      { value: 'Clothing', label: 'Vêtements' },
      { value: 'Shoes',    label: 'Chaussures' },
    ])
  })

  it('écarte les valeurs inconnues et les doublons', () => {
    // Une valeur hors liste ne compte pas : il ne reste qu'une catégorie, donc pas de champ.
    expect(categoryField(['Shoes', 'Shoes', 'Gadgets'])).toBeUndefined()
  })

  it('placé avant la résolution souhaitée', () => {
    const form = buildReturnForm(vendorWith(['Shoes', 'Clothing']), null)
    const ids = allFields(form).map((f) => f.id)
    expect(ids.indexOf(PRODUCT_CATEGORY_FIELD_ID)).toBeGreaterThan(-1)
    expect(ids.indexOf(PRODUCT_CATEGORY_FIELD_ID)).toBeLessThan(ids.indexOf('desired_resolution'))
  })

  it('le formulaire passe en v3, toujours rendable par un moteur v1', () => {
    expect(RETURN_FORM_VERSION).toBe(3)
    expect(RETURN_FORM_MIN_COMPATIBLE_VERSION).toBe(1)
  })
})
