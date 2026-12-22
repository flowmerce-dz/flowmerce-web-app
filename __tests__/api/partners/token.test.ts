import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => {
  const tx = {
    partnerAuthCode: { updateMany: vi.fn(), update: vi.fn() },
    partnerLink:     { updateMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    apiKey:          { create: vi.fn(), updateMany: vi.fn() },
  }
  return {
    tx,
    partnerFind:    vi.fn(),
    codeFind:       vi.fn(),
    keyUpdateMany:  vi.fn(),
    auditCreate:    vi.fn(),
    transaction:    vi.fn(),
    rateLimit:      vi.fn(),
    logError:       vi.fn(),
    logWarn:        vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerApp:        { findUnique: h.partnerFind },
    partnerAuthCode:   { findUnique: h.codeFind },
    apiKey:            { updateMany: h.keyUpdateMany },
    partnerAuditEvent: { create: h.auditCreate },
    $transaction:      h.transaction,
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: h.logWarn, info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import { POST } from '@/app/api/partners/token/route'
import { hashToken, pkceChallengeS256 } from '@/lib/partners/crypto'
import { hashApiKey } from '@/lib/utils'

const SECRET = 'fms_secret'
const basic = (id: string, s: string) => 'Basic ' + Buffer.from(`${id}:${s}`).toString('base64')
const REDIRECT = 'https://shop.example/cb'
const STATE = 'etat-12345678'
const CODE = 'fma_code-brut'
const VERIFIER = 'v'.repeat(43) + '-._~0123456789'

const partner = (over: Record<string, unknown> = {}) => ({
  id: 'p1', name: 'Caba', clientId: 'fmc_abc', secretHash: hashToken(SECRET), status: 'APPROVED',
  redirectUris: [REDIRECT], ...over,
})

const AUTHORIZED_AT = new Date(Date.now() - 5_000)

const link = (over: Record<string, unknown> = {}) => ({
  id: 'l1', partnerAppId: 'p1', vendorId: 'v1', externalVendorId: 'ext-1', status: 'ACTIVE',
  revokedAt: null, apiKeyId: null, ...over,
})

const authCode = (over: Record<string, unknown> = {}) => ({
  id: 'ac1',
  codeHash: hashToken(CODE),
  connectRequestId: 'r1',
  linkId: 'l1',
  issuedApiKeyId: null,
  expiresAt: new Date(Date.now() + 60_000),
  usedAt: null,
  connectRequest: {
    id: 'r1', partnerAppId: 'p1', redirectUri: REDIRECT, state: STATE,
    externalVendorId: 'ext-1', usedAt: AUTHORIZED_AT,
    codeChallenge: pkceChallengeS256(VERIFIER),
  },
  link: link(),
  ...over,
})

const validBody = (over: Record<string, unknown> = {}) => ({
  code: CODE, code_verifier: VERIFIER, redirect_uri: REDIRECT, state: STATE, ...over,
})

function call(
  body: unknown,
  headers: Record<string, string> = { authorization: basic('fmc_abc', SECRET) },
  raw = false,
) {
  return POST(new NextRequest('http://x/api/partners/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9', ...headers },
    body: raw ? (body as string) : JSON.stringify(body),
  }))
}

async function expectInvalidGrant(res: Response) {
  expect(res.status).toBe(400)
  expect(res.headers.get('Cache-Control')).toBe('no-store')
  expect(await res.json()).toEqual({ code: 'invalid_grant', error: 'Code d’autorisation invalide ou expiré' })
}

beforeEach(() => {
  vi.clearAllMocks()
  h.partnerFind.mockResolvedValue(partner())
  h.rateLimit.mockResolvedValue(true)
  h.codeFind.mockResolvedValue(authCode())
  h.keyUpdateMany.mockResolvedValue({ count: 1 })
  h.auditCreate.mockResolvedValue({})
  h.transaction.mockImplementation(async (fn: (tx: typeof h.tx) => unknown) => fn(h.tx))
  h.tx.partnerAuthCode.updateMany.mockResolvedValue({ count: 1 })
  h.tx.partnerAuthCode.update.mockResolvedValue({})
  h.tx.partnerLink.updateMany.mockResolvedValue({ count: 1 })
  h.tx.partnerLink.findUnique.mockResolvedValue({ ...link(), vendor: { id: 'v1', status: 'PENDING' } })
  h.tx.partnerLink.update.mockResolvedValue({})
  h.tx.apiKey.create.mockResolvedValue({ id: 'k-new' })
  h.tx.apiKey.updateMany.mockResolvedValue({ count: 1 })
})

describe('POST /api/partners/token', () => {
  it('échange le code : 200, clé flk_ renvoyée une fois, condensat seul en base', async () => {
    const res = await call(validBody())
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const json = await res.json()
    expect(json).toEqual({
      access_key: expect.stringMatching(/^flk_/),
      vendor: { id: 'v1', status: 'PENDING' },
      link_id: 'l1',
    })

    expect(h.codeFind).toHaveBeenCalledWith({
      where: { codeHash: hashToken(CODE) },
      include: { connectRequest: true, link: true },
    })

    const data = h.tx.apiKey.create.mock.calls[0][0].data
    expect(data).toEqual({
      vendorId: 'v1',
      name: 'Plateforme Caba',
      key: hashApiKey(json.access_key),
      keyPrefix: json.access_key.slice(0, 12),
      partnerAppId: 'p1',
    })
    expect(JSON.stringify(h.tx.apiKey.create.mock.calls)).not.toContain(json.access_key)

    expect(h.tx.partnerLink.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data:  { status: 'ACTIVE', revokedAt: null, apiKeyId: 'k-new', lastUsedAt: expect.any(Date) },
    })
    expect(h.tx.partnerAuthCode.update).toHaveBeenCalledWith({
      where: { id: 'ac1' },
      data:  { issuedApiKeyId: 'k-new' },
    })
    // Toutes les autres clés actives du partenaire pour ce vendeur sont désactivées.
    expect(h.tx.apiKey.updateMany).toHaveBeenCalledWith({
      where: { vendorId: 'v1', partnerAppId: 'p1', isActive: true, id: { not: 'k-new' } },
      data:  { isActive: false },
    })
  })

  it('première activation : le lien jamais activé devient ACTIVE, daté de l’échange', async () => {
    h.tx.partnerLink.findUnique.mockResolvedValue({
      ...link({ status: 'REVOKED' }), vendor: { id: 'v1', status: 'PENDING' },
    })
    expect((await call(validBody())).status).toBe(200)
    expect(h.tx.partnerLink.update.mock.calls[0][0].data).toMatchObject({
      status: 'ACTIVE', revokedAt: null, apiKeyId: 'k-new', linkedAt: expect.any(Date),
    })
  })

  it('lien révoqué puis ré-autorisé : réactivé par l’échange, date de liaison d’origine gardée', async () => {
    h.tx.partnerLink.findUnique.mockResolvedValue({
      ...link({ status: 'REVOKED', revokedAt: new Date(AUTHORIZED_AT.getTime() - 60_000) }),
      vendor: { id: 'v1', status: 'APPROVED' },
    })
    expect((await call(validBody())).status).toBe(200)
    const { data } = h.tx.partnerLink.update.mock.calls[0][0]
    expect(data).toMatchObject({ status: 'ACTIVE', revokedAt: null, apiKeyId: 'k-new' })
    expect(data).not.toHaveProperty('linkedAt')
  })

  it('demande sans date d’autorisation (état impossible) → 400, lien non touché', async () => {
    h.codeFind.mockResolvedValue(authCode({ connectRequest: { ...authCode().connectRequest, usedAt: null } }))
    await expectInvalidGrant(await call(validBody()))
    expect(h.tx.partnerLink.updateMany).not.toHaveBeenCalled()
  })

  it('verrouille le lien avant de lire sa clé : même boutique, et pas de révocation depuis l’autorisation', async () => {
    await call(validBody())
    expect(h.tx.partnerLink.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'l1',
        externalVendorId: 'ext-1',
        OR: [{ status: 'ACTIVE' }, { revokedAt: null }, { revokedAt: { lt: AUTHORIZED_AT } }],
      },
      data:  { lastUsedAt: expect.any(Date) },
    })
    const lockAt = h.tx.partnerLink.updateMany.mock.invocationCallOrder[0]
    expect(h.tx.partnerAuthCode.updateMany.mock.invocationCallOrder[0]).toBeLessThan(lockAt)
    expect(lockAt).toBeLessThan(h.tx.partnerLink.findUnique.mock.invocationCallOrder[0])
    expect(lockAt).toBeLessThan(h.tx.apiKey.create.mock.invocationCallOrder[0])
    expect(h.tx.apiKey.create.mock.invocationCallOrder[0])
      .toBeLessThan(h.tx.apiKey.updateMany.mock.invocationCallOrder[0])
  })

  it('consomme le code de façon conditionnelle', async () => {
    await call(validBody())
    expect(h.tx.partnerAuthCode.updateMany).toHaveBeenCalledWith({
      where: { id: 'ac1', usedAt: null, expiresAt: { gt: expect.any(Date) } },
      data:  { usedAt: expect.any(Date) },
    })
  })

  it('journalise CODE_EXCHANGED sans valeur secrète', async () => {
    const res = await call(validBody())
    const { access_key } = await res.json()
    expect(h.auditCreate).toHaveBeenCalledTimes(1)
    const a = h.auditCreate.mock.calls[0][0].data
    expect(a.action).toBe('CODE_EXCHANGED')
    expect(a.actorType).toBe('PARTNER')
    expect(a.actorId).toBe('p1')
    expect(a.partnerAppId).toBe('p1')
    expect(a.vendorId).toBe('v1')
    expect(a.linkId).toBe('l1')
    expect(a.ip).toBe('203.0.113.9')
    expect(a.metadata).toEqual({ grantId: 'ac1' })
    const everything = JSON.stringify([h.auditCreate.mock.calls, h.logError.mock.calls, h.logWarn.mock.calls])
    for (const secret of [access_key, CODE, VERIFIER]) expect(everything).not.toContain(secret)
  })

  it('2e échange (nouveau code) : l’ancienne clé du lien est désactivée', async () => {
    h.codeFind.mockResolvedValue(authCode({ link: link({ apiKeyId: 'k-old' }) }))
    h.tx.partnerLink.findUnique.mockResolvedValue({
      ...link({ apiKeyId: 'k-old' }), vendor: { id: 'v1', status: 'APPROVED' },
    })
    const res = await call(validBody())
    expect(res.status).toBe(200)
    expect((await res.json()).vendor).toEqual({ id: 'v1', status: 'APPROVED' })
    expect(h.tx.apiKey.updateMany).toHaveBeenCalledWith({
      where: { vendorId: 'v1', partnerAppId: 'p1', isActive: true, id: { not: 'k-new' } },
      data:  { isActive: false },
    })
    expect(h.tx.partnerLink.update.mock.calls[0][0].data.apiKeyId).toBe('k-new')
  })

  it('code inconnu → 400 invalid_grant, aucune écriture', async () => {
    h.codeFind.mockResolvedValue(null)
    await expectInvalidGrant(await call(validBody()))
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.keyUpdateMany).not.toHaveBeenCalled()
  })

  it('code expiré → 400 invalid_grant, non consommé', async () => {
    h.codeFind.mockResolvedValue(authCode({ expiresAt: new Date(Date.now() - 1) }))
    await expectInvalidGrant(await call(validBody()))
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.tx.apiKey.create).not.toHaveBeenCalled()
  })

  it('code d’un autre partenaire → 400, aucun effet (pas de désactivation)', async () => {
    h.codeFind.mockResolvedValue(authCode({
      usedAt: new Date(),
      issuedApiKeyId: 'k-issued',
      connectRequest: { ...authCode().connectRequest, partnerAppId: 'p2' },
      link: link({ partnerAppId: 'p2' }),
    }))
    await expectInvalidGrant(await call(validBody()))
    expect(h.keyUpdateMany).not.toHaveBeenCalled()
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  it('code réutilisé après succès → 400, clé émise désactivée, CODE_REUSE_DETECTED', async () => {
    h.codeFind.mockResolvedValue(authCode({ usedAt: new Date(Date.now() - 5_000), issuedApiKeyId: 'k-issued' }))
    await expectInvalidGrant(await call(validBody()))
    expect(h.keyUpdateMany).toHaveBeenCalledWith({
      where: { id: 'k-issued', isActive: true },
      data:  { isActive: false },
    })
    expect(h.transaction).not.toHaveBeenCalled()
    const a = h.auditCreate.mock.calls[0][0].data
    expect(a.action).toBe('CODE_REUSE_DETECTED')
    expect(a.actorType).toBe('PARTNER')
    expect(a.actorId).toBe('p1')
    expect(a.vendorId).toBe('v1')
    expect(a.linkId).toBe('l1')
    expect(a.metadata).toEqual({ grantId: 'ac1', credentialId: 'k-issued' })
  })

  it('code réutilisé sans clé émise → 400, audit, aucune désactivation', async () => {
    h.codeFind.mockResolvedValue(authCode({ usedAt: new Date(Date.now() - 5_000) }))
    await expectInvalidGrant(await call(validBody()))
    expect(h.keyUpdateMany).not.toHaveBeenCalled()
    expect(h.auditCreate.mock.calls[0][0].data.action).toBe('CODE_REUSE_DETECTED')
  })

  it('consommation concurrente perdue (count 0) → 400, aucune clé créée', async () => {
    h.tx.partnerAuthCode.updateMany.mockResolvedValue({ count: 0 })
    await expectInvalidGrant(await call(validBody()))
    expect(h.tx.apiKey.create).not.toHaveBeenCalled()
    expect(h.tx.partnerLink.update).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  describe('échecs après consommation : le code est brûlé (transaction validée), aucune clé', () => {
    const cases: [string, () => void][] = [
      ['PKCE faux', () => {}],
      ['state faux', () => {}],
      ['redirect_uri différente', () => {}],
      // Verrou refusé : lien révoqué depuis l'autorisation, ou passé à une autre boutique.
      ['lien révoqué depuis (verrou count 0)', () => h.tx.partnerLink.updateMany.mockResolvedValue({ count: 0 })],
      ['lien absent', () => h.tx.partnerLink.findUnique.mockResolvedValue(null)],
    ]
    const bodies: Record<string, Record<string, unknown>> = {
      'PKCE faux': { code_verifier: 'w'.repeat(43) },
      'state faux': { state: STATE + 'x' },
      'redirect_uri différente': { redirect_uri: REDIRECT + '/' },
    }
    it.each(cases)('%s', async (label, setup) => {
      setup()
      await expectInvalidGrant(await call(validBody(bodies[label] ?? {})))
      expect(h.tx.partnerAuthCode.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { usedAt: expect.any(Date) } }),
      )
      // La transaction n'est pas annulée : la consommation reste validée.
      await expect(h.transaction.mock.results[0].value).resolves.toBeNull()
      expect(h.tx.apiKey.create).not.toHaveBeenCalled()
      expect(h.tx.apiKey.updateMany).not.toHaveBeenCalled()
      expect(h.tx.partnerLink.update).not.toHaveBeenCalled()
      expect(h.auditCreate).not.toHaveBeenCalled()
    })
  })

  it('verrou refusé (révoqué depuis, autre boutique) → aucune lecture de clé ni création, code brûlé', async () => {
    h.tx.partnerLink.updateMany.mockResolvedValue({ count: 0 })
    await expectInvalidGrant(await call(validBody()))
    await expect(h.transaction.mock.results[0].value).resolves.toBeNull()
    expect(h.tx.partnerAuthCode.updateMany).toHaveBeenCalled()
    expect(h.tx.partnerLink.findUnique).not.toHaveBeenCalled()
    expect(h.tx.apiKey.create).not.toHaveBeenCalled()
    expect(h.tx.apiKey.updateMany).not.toHaveBeenCalled()
  })

  it.each([
    ['PKCE faux', { code_verifier: 'w'.repeat(43) }],
    ['state faux', { state: STATE + 'x' }],
    ['redirect_uri différente', { redirect_uri: REDIRECT + '/' }],
  ])('%s → le lien n’est pas verrouillé ni touché', async (_l, over) => {
    await expectInvalidGrant(await call(validBody(over)))
    expect(h.tx.partnerLink.updateMany).not.toHaveBeenCalled()
  })

  it('code_verifier hors format (trop court) → 400 invalid_grant, code brûlé', async () => {
    const short = 'a'.repeat(42)
    h.codeFind.mockResolvedValue(authCode({
      connectRequest: { ...authCode().connectRequest, codeChallenge: pkceChallengeS256(short) },
    }))
    await expectInvalidGrant(await call(validBody({ code_verifier: short })))
    expect(h.tx.partnerAuthCode.updateMany).toHaveBeenCalled()
    expect(h.tx.apiKey.create).not.toHaveBeenCalled()
  })

  it('401 sans signature', async () => {
    const res = await call(validBody(), {})
    expect(res.status).toBe(401)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect((await res.json()).code).toBe('invalid_client')
    expect(h.codeFind).not.toHaveBeenCalled()
  })

  it('401 secret faux', async () => {
    const res = await call(validBody(), { authorization: basic('fmc_abc', 'nope') })
    expect(res.status).toBe(401)
    expect(h.codeFind).not.toHaveBeenCalled()
  })

  it.each(['PENDING', 'SUSPENDED'])('403 partenaire %s', async (status) => {
    h.partnerFind.mockResolvedValue(partner({ status }))
    const res = await call(validBody())
    expect(res.status).toBe(403)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect((await res.json()).code).toBe('partner_not_approved')
    expect(h.codeFind).not.toHaveBeenCalled()
  })

  it('429 si la limite est dépassée', async () => {
    h.rateLimit.mockResolvedValue(false)
    const res = await call(validBody())
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect((await res.json()).code).toBe('rate_limited')
    expect(h.rateLimit).toHaveBeenCalledWith('partners:token:p1', 30, 60_000)
    expect(h.codeFind).not.toHaveBeenCalled()
  })

  it.each([
    ['code vide', { code: '' }],
    ['code trop long', { code: 'a'.repeat(257) }],
    ['state vide', { state: '' }],
    ['state trop long', { state: 'a'.repeat(257) }],
    ['redirect_uri trop longue', { redirect_uri: 'https://a.b/' + 'a'.repeat(2048) }],
    ['code_verifier absent', { code_verifier: undefined }],
    ['code numérique', { code: 123 }],
  ])('400 invalid_request : %s', async (_l, over) => {
    const res = await call(validBody(over))
    expect(res.status).toBe(400)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect((await res.json()).code).toBe('invalid_request')
    expect(h.codeFind).not.toHaveBeenCalled()
  })

  it('400 invalid_request si le corps n’est pas du JSON', async () => {
    const res = await call('{oops', undefined, true)
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_request')
  })

  it('503 service_unavailable si la base échoue', async () => {
    h.codeFind.mockRejectedValue(new Error('db down'))
    const res = await call(validBody())
    expect(res.status).toBe(503)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Retry-After')).toBe('30')
    expect((await res.json()).code).toBe('service_unavailable')
    expect(JSON.stringify(h.logError.mock.calls)).not.toContain(CODE)
  })

  it('503 si la transaction échoue', async () => {
    h.tx.apiKey.create.mockRejectedValue(new Error('boom'))
    const res = await call(validBody())
    expect(res.status).toBe(503)
    expect((await res.json()).code).toBe('service_unavailable')
    expect(h.auditCreate).not.toHaveBeenCalled()
  })
})
