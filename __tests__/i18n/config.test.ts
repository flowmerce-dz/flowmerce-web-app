import { describe, expect, it } from 'vitest'
import { intlLocale, isLocale, localeDir, negotiateLocale } from '@/i18n/config'

describe('negotiateLocale', () => {
  it('français sans en-tête', () => {
    expect(negotiateLocale(null)).toBe('fr')
    expect(negotiateLocale('')).toBe('fr')
  })

  it('variante régionale → langue', () => {
    expect(negotiateLocale('ar-DZ,ar;q=0.9')).toBe('ar')
    expect(negotiateLocale('en-GB')).toBe('en')
  })

  it('respecte les poids q, puis l’ordre', () => {
    expect(negotiateLocale('en;q=0.5, ar;q=0.8, fr;q=0.1')).toBe('ar')
    expect(negotiateLocale('de, en, fr')).toBe('en')
  })

  it('ignore les langues non prises en charge et q=0', () => {
    expect(negotiateLocale('de-DE, es;q=0.8')).toBe('fr')
    expect(negotiateLocale('ar;q=0, en;q=0.2')).toBe('en')
  })
})

describe('helpers de langue', () => {
  it('sens de lecture', () => {
    expect(localeDir('ar')).toBe('rtl')
    expect(localeDir('fr')).toBe('ltr')
    expect(localeDir('en')).toBe('ltr')
  })

  it('locale Intl : chiffres latins en arabe algérien', () => {
    expect(intlLocale('ar')).toBe('ar-DZ')
    expect(new Intl.NumberFormat(intlLocale('ar')).format(1234)).toMatch(/1.?234/)
  })

  it('isLocale', () => {
    expect(isLocale('ar')).toBe(true)
    expect(isLocale('de')).toBe(false)
    expect(isLocale(undefined)).toBe(false)
  })
})
