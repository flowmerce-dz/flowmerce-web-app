import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  partnerFind: vi.fn(),
  reqCreate: vi.fn(),
  reqFind: vi.fn(),
  auditCreate: vi.fn(),
  rateLimit: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerApp: { findUnique: h.partnerFind },
    partnerConnectRequest: { create: h.reqCreate, findUnique: h.reqFind },
    partnerAuditEvent: { create: h.auditCreate },
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import { POST } from '@/app/api/partners/connect-requests/route'
import { findUsableConnectRequest } from '@/lib/partners/connect-requests'
import { hashToken } from '@/lib/partners/crypto'
import { env } from '@/lib/env'

const SECRET = 'fms_secret'
const basic = (id: string, s: string) => 'Basic ' + Buffer.from(`${id}:${s}`).toString('base64')
const REDIRECT = 'https://shop.example/cb'

const partner = (over: Record<string, unknown> = {}) => ({
  id: 'p1', clientId: 'fmc_abc', secretHash: hashToken(SECRET), status: 'APPROVED',
  redirectUris: [REDIRECT], ...over,
})

const validBody = (over: Record<string, unknown> = {}) => ({
  email: '  Ahmed@Exemple.COM ',
  name: 'Ahmed Benali',
  phone: ' 0555 12 34 56 ',
  shop_name: 'Caba Store',
  external_vendor_id: 'ext-1',
  redirect_uri: REDIRECT,
  state: 'abcdefgh',
  code_challenge: 'A'.repeat(43),
  code_challenge_method: 'S256',
  ...over,
})

function call(
  body: unknown,
  headers: Record<string, string> = { authorization: basic('fmc_abc', SECRET) },
  raw = false,
) {
  return POST(new NextRequest('http://x/api/partners/connect-requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: raw ? (body as string) : JSON.stringify(body),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  h.partnerFind.mockResolvedValue(partner())
  h.rateLimit.mockResolvedValue(true)
  h.reqCreate.mockResolvedValue({ id: 'r1' })
  h.auditCreate.mockResolvedValue({})
})

describe('POST /api/partners/connect-requests', () => {
  it('cree la demande : 201, jeton fmr_, condensat seul en base', async () => {
    const res = await call(validBody())
    expect(res.status).toBe(201)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const json = await res.json()
    expect(json.request_token).toMatch(/^fmr_/)
    expect(json.authorize_url).toBe(`https://app.test/connect/authorize?request=${json.request_token}`)
    expect(json.expires_in).toBe(600)

    const data = h.reqCreate.mock.calls[0][0].data
    expect(data.tokenHash).toBe(hashToken(json.request_token))
    expect(JSON.stringify(data)).not.toContain(json.request_token)
    expect(data.partnerAppId).toBe('p1')
    expect(data.email).toBe('ahmed@exemple.com')
    expect(data.phone).toBe('0555 12 34 56')
    expect(data.shopName).toBe('Caba Store')
    expect(data.externalVendorId).toBe('ext-1')
    expect(data.redirectUri).toBe(REDIRECT)
    expect(data.codeChallenge).toBe('A'.repeat(43))
    const ttl = data.expiresAt.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(590_000)
    expect(ttl).toBeLessThanOrEqual(600_000)
  })

  it('authorize_url bien formée même si NEXT_PUBLIC_BASE_URL se termine par / (pas de //)', async () => {
    const mutable = env as { NEXT_PUBLIC_BASE_URL: string }
    mutable.NEXT_PUBLIC_BASE_URL = 'https://app.test/'
    try {
      const json = await (await call(validBody())).json()
      expect(json.authorize_url).toBe(`https://app.test/connect/authorize?request=${json.request_token}`)
    } finally {
      mutable.NEXT_PUBLIC_BASE_URL = 'https://app.test'
    }
  })

  it('erreur de base → 503 service_unavailable, no-store, Retry-After, journal sans secret', async () => {
    h.reqCreate.mockRejectedValue(new Error('db down'))
    const res = await call(validBody())
    expect(res.status).toBe(503)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(await res.json()).toEqual({ error: 'Service temporairement indisponible', code: 'service_unavailable' })
    expect(h.logError).toHaveBeenCalledWith('partners.connect_request_error', { partnerAppId: 'p1' })
  })

  it('journalise CONNECT_REQUEST_CREATED', async () => {
    await call(validBody())
    const a = h.auditCreate.mock.calls[0][0].data
    expect(a.action).toBe('CONNECT_REQUEST_CREATED')
    expect(a.actorType).toBe('PARTNER')
    expect(a.actorId).toBe('p1')
    expect(a.metadata).toEqual({ requestId: 'r1', externalVendorId: 'ext-1' })
  })

  it('401 sans signature', async () => {
    expect((await call(validBody(), {})).status).toBe(401)
    expect(h.reqCreate).not.toHaveBeenCalled()
  })

  it('401 secret faux', async () => {
    const res = await call(validBody(), { authorization: basic('fmc_abc', 'nope') })
    expect(res.status).toBe(401)
  })

  it.each(['PENDING', 'SUSPENDED'])('403 partenaire %s', async (status) => {
    h.partnerFind.mockResolvedValue(partner({ status }))
    const res = await call(validBody())
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('partner_not_approved')
  })

  it('400 invalid_redirect_uri si non enregistree', async () => {
    const res = await call(validBody({ redirect_uri: 'https://shop.example/cb/' }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_redirect_uri')
    expect(h.reqCreate).not.toHaveBeenCalled()
  })

  it.each([
    ['methode plain', { code_challenge_method: 'plain' }],
    ['state de 7 caracteres', { state: 'abcdefg' }],
    ['e-mail invalide', { email: 'pas-un-email' }],
    ['challenge de 42 caracteres', { code_challenge: 'A'.repeat(42) }],
    ['challenge hors base64url', { code_challenge: 'A'.repeat(42) + '=' }],
    ['telephone vide', { phone: '   ' }],
  ])('400 invalid_request : %s', async (_l, over) => {
    const res = await call(validBody(over))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_request')
    expect(h.reqCreate).not.toHaveBeenCalled()
  })

  it('400 invalid_request si le corps n est pas du JSON', async () => {
    const res = await call('{oops', undefined, true)
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_request')
  })

  it('429 si la limite est depassee', async () => {
    h.rateLimit.mockResolvedValue(false)
    const res = await call(validBody())
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect((await res.json()).code).toBe('rate_limited')
    expect(h.rateLimit).toHaveBeenCalledWith('partners:connect:p1', 60, 60_000)
    expect(h.reqCreate).not.toHaveBeenCalled()
  })
})

describe('findUsableConnectRequest', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'r1', tokenHash: 'x', usedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    partnerApp: partner(), ...over,
  })

  it('retourne la demande avec son partenaire, sans rien ecrire', async () => {
    h.reqFind.mockResolvedValue(row())
    const r = await findUsableConnectRequest('fmr_raw')
    expect(r?.id).toBe('r1')
    expect(h.reqFind).toHaveBeenCalledWith({
      where: { tokenHash: hashToken('fmr_raw') },
      include: { partnerApp: true },
    })
    expect(h.reqCreate).not.toHaveBeenCalled()
  })

  it('null si inconnue', async () => {
    h.reqFind.mockResolvedValue(null)
    expect(await findUsableConnectRequest('fmr_raw')).toBeNull()
  })

  it('null si expiree', async () => {
    h.reqFind.mockResolvedValue(row({ expiresAt: new Date(Date.now() - 1) }))
    expect(await findUsableConnectRequest('fmr_raw')).toBeNull()
  })

  it('null si utilisee', async () => {
    h.reqFind.mockResolvedValue(row({ usedAt: new Date() }))
    expect(await findUsableConnectRequest('fmr_raw')).toBeNull()
  })

  it('null si partenaire suspendu', async () => {
    h.reqFind.mockResolvedValue(row({ partnerApp: partner({ status: 'SUSPENDED' }) }))
    expect(await findUsableConnectRequest('fmr_raw')).toBeNull()
  })
})
