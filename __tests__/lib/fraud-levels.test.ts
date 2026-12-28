// Niveaux de protection contre les abus (lib/fraud-levels.ts).
//
// Un client est suspect quand Fraud_Score >= seuil : Strict doit donc avoir le
// seuil le plus bas. Avant le correctif, la page marchand enregistrait
// Strict = 85 et Flexible = 40, soit le sens inverse.
import { describe, it, expect } from 'vitest'
import { FRAUD_LEVELS, fraudLevelFor, thresholdToLevel } from '@/lib/fraud-levels'

const thresholdOf = (id: string) => FRAUD_LEVELS.find((l) => l.id === id)?.threshold

describe('FRAUD_LEVELS', () => {
  it('chaque niveau enregistre le bon seuil', () => {
    expect(thresholdOf('STRICT')).toBe(40)
    expect(thresholdOf('BALANCED')).toBe(70)
    expect(thresholdOf('FLEXIBLE')).toBe(85)
  })

  it('Strict alerte plus tôt que Équilibré, qui alerte plus tôt que Flexible', () => {
    expect(thresholdOf('STRICT')!).toBeLessThan(thresholdOf('BALANCED')!)
    expect(thresholdOf('BALANCED')!).toBeLessThan(thresholdOf('FLEXIBLE')!)
  })

  it('garde les mots affichés au marchand', () => {
    expect(FRAUD_LEVELS.map((l) => [l.id, l.label])).toEqual([
      ['STRICT', 'Strict'],
      ['BALANCED', 'Équilibré'],
      ['FLEXIBLE', 'Flexible'],
    ])
  })

  it('le seuil enregistré pour un niveau réaffiche ce même niveau', () => {
    for (const level of FRAUD_LEVELS) {
      expect(thresholdToLevel(level.threshold)).toBe(level.id)
    }
  })
})

describe('thresholdToLevel', () => {
  it.each([
    [0,   'STRICT'],
    [40,  'STRICT'],
    [54,  'STRICT'],
    [55,  'BALANCED'],
    [70,  'BALANCED'],
    [79,  'BALANCED'],
    [80,  'FLEXIBLE'],
    [85,  'FLEXIBLE'],
    [100, 'FLEXIBLE'],
  ])('seuil %i → %s', (threshold, level) => {
    expect(thresholdToLevel(threshold)).toBe(level)
  })
})

describe('fraudLevelFor', () => {
  it.each([
    [54, 'Strict'],
    [55, 'Équilibré'],
    [79, 'Équilibré'],
    [80, 'Flexible'],
  ])('seuil %i → « %s »', (threshold, label) => {
    expect(fraudLevelFor(threshold).label).toBe(label)
  })
})
