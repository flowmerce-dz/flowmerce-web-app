import { describe, it, expect } from 'vitest'
import {
  generateToken, hashToken, safeEqual, pkceChallengeS256,
  isValidCodeVerifier, generateEmailCode,
} from '@/lib/partners/crypto'
import { hashApiKey } from '@/lib/utils'

describe('generateToken', () => {
  it('préfixe et longueur selon le type', () => {
    expect(generateToken('fmc')).toMatch(/^fmc_[A-Za-z0-9_-]{22}$/)
    for (const p of ['fms', 'fmr', 'fma', 'fmt'] as const) {
      expect(generateToken(p)).toMatch(new RegExp(`^${p}_[A-Za-z0-9_-]{43}$`))
    }
  })
  it('deux appels donnent des valeurs différentes', () => {
    expect(generateToken('fms')).not.toBe(generateToken('fms'))
  })
})

describe('hashToken', () => {
  it('égal à hashApiKey', () => {
    expect(hashToken('fms_abc')).toBe(hashApiKey('fms_abc'))
  })
})

describe('safeEqual', () => {
  it('compare en tenant compte des longueurs', () => {
    expect(safeEqual('a', 'a')).toBe(true)
    expect(safeEqual('a', 'b')).toBe(false)
    expect(safeEqual('a', 'aa')).toBe(false)
  })
})

describe('PKCE', () => {
  it('vecteur RFC 7636', () => {
    expect(pkceChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'))
      .toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })
  it('valide le code_verifier', () => {
    expect(isValidCodeVerifier('a'.repeat(43))).toBe(true)
    expect(isValidCodeVerifier('a'.repeat(128))).toBe(true)
    expect(isValidCodeVerifier('a'.repeat(42))).toBe(false)
    expect(isValidCodeVerifier('a'.repeat(129))).toBe(false)
    expect(isValidCodeVerifier('a'.repeat(42) + '!')).toBe(false)
    expect(isValidCodeVerifier('A-._~' + 'a'.repeat(38))).toBe(true)
  })
})

describe('generateEmailCode', () => {
  it('6 chiffres', () => {
    for (let i = 0; i < 50; i++) expect(generateEmailCode()).toMatch(/^\d{6}$/)
  })
})
