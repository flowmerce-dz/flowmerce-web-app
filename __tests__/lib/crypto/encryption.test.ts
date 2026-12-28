import { describe, it, expect, beforeEach, vi } from 'vitest'
import { randomBytes } from 'node:crypto'

const { mockEnv } = vi.hoisted(() => ({ mockEnv: {} as Record<string, unknown> }))
vi.mock('@/lib/env', () => ({ env: mockEnv }))

import {
  assertEncryptionKey,
  decrypt,
  DecryptionError,
  encrypt,
  EncryptionKeyError,
} from '@/lib/crypto/encryption'

const KEY = randomBytes(32).toString('base64')

describe('lib/crypto/encryption', () => {
  beforeEach(() => {
    mockEnv.INTEGRATION_ENCRYPTION_KEY = KEY
  })

  it('chiffre puis déchiffre (aller-retour)', () => {
    const payload = encrypt('{"secretKey":"sk_live_123456"}', 'ctx')
    expect(payload).toMatch(/^v1:[\w-]+:[\w-]+:[\w-]+$/)
    expect(payload).not.toContain('sk_live_123456')
    expect(decrypt(payload, 'ctx')).toBe('{"secretKey":"sk_live_123456"}')
  })

  it('produit un texte chiffré différent à chaque appel (IV aléatoire)', () => {
    expect(encrypt('x', 'ctx')).not.toBe(encrypt('x', 'ctx'))
  })

  it('refuse un autre contexte (ligne recopiée chez un autre marchand)', () => {
    const payload = encrypt('secret', 'delivery:vendorA:ZR_EXPRESS')
    expect(() => decrypt(payload, 'delivery:vendorB:ZR_EXPRESS')).toThrow(DecryptionError)
  })

  it('refuse un texte chiffré altéré', () => {
    const [v, iv, tag, data] = encrypt('secret', 'ctx').split(':')
    const flipped = Buffer.from(data, 'base64url')
    flipped[0] ^= 0xff
    expect(() => decrypt([v, iv, tag, flipped.toString('base64url')].join(':'), 'ctx')).toThrow(DecryptionError)
    expect(() => decrypt('n/importe/quoi', 'ctx')).toThrow(DecryptionError)
  })

  it('refuse une autre clé', () => {
    const payload = encrypt('secret', 'ctx')
    mockEnv.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
    expect(() => decrypt(payload, 'ctx')).toThrow(DecryptionError)
  })

  it('lève une erreur explicite quand la clé est absente', () => {
    delete mockEnv.INTEGRATION_ENCRYPTION_KEY
    expect(() => encrypt('secret')).toThrow(EncryptionKeyError)
    expect(() => encrypt('secret')).toThrow(/INTEGRATION_ENCRYPTION_KEY/)
    expect(() => assertEncryptionKey()).toThrow(EncryptionKeyError)
  })

  it('lève une erreur explicite quand la clé ne fait pas 32 octets', () => {
    mockEnv.INTEGRATION_ENCRYPTION_KEY = randomBytes(16).toString('base64')
    expect(() => encrypt('secret')).toThrow(EncryptionKeyError)
  })

  it("ne cite jamais le texte clair dans l'erreur de déchiffrement", () => {
    const payload = encrypt('sk_tres_secret', 'ctx')
    try {
      decrypt(payload, 'autre')
    } catch (err) {
      expect(String((err as Error).message)).not.toContain('sk_tres_secret')
    }
  })
})
