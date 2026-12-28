import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  keyFind:      vi.fn(),
  ticketCreate: vi.fn(),
  auditCreate:  vi.fn(),
  rateLimit:    vi.fn(),
  logError:     vi.fn(),
  logWarn:      vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    apiKey:             { findUnique: h.keyFind },
    partnerLoginTicket: { create: h.ticketCreate },
    partnerAuditEvent:  { create: h.auditCreate },
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: h.logWarn, info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import { POST } from '@/app/api/partners/login-tickets/route'
import { hashToken } from '@/lib/partners/crypto'

const KEY = 'flk_cle-partenaire'

const record = (over: Record<string, unknown> = {}) => ({
  id: 'k1',
  key: hashToken(KEY),
  isActive: true,
  partnerAppId: 'p1',
  partnerApp: { id: 'p1', status: 'APPROVED' },
  partnerLink: { id: 'l1', partnerAppId: 'p1', vendorId: 'v1', status: 'ACTIVE', apiKeyId: 'k1' },
  vendor: { id: 'v1', status: 'PENDING', user: { id: 'u1', role: 'VENDOR' } },
  ...over,
})

function call(headers: Record<string, string> = { authorization: `Bearer ${KEY}` }) {
  return POST(new NextRequest('http://x/api/partners/login-tickets', {
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.9', ...headers },
  }))
}

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status)
  expect(res.headers.get('Cache-Control')).toBe('no-store')
  const json = await res.json()
  expect(json.code).toBe(code)
  expect(typeof json.error).toBe('string')
}

beforeEach(() => {
  vi.clearAllMocks()
  h.keyFind.mockResolvedValue(record())
  h.ticketCreate.mockResolvedValue({ id: 't1' })
  h.auditCreate.mockResolvedValue({})
  h.rateLimit.mockResolvedValue(true)
})

describe('POST /api/partners/login-tickets', () => {
  it('201 : URL d’entrée avec ticket fmt_, 60 s, no-store (vendeur PENDING accepté)', async () => {
    const res = await call()
    expect(res.status).toBe(201)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const json = await res.json()
    expect(json).toEqual({
      url: expect.stringMatching(/^https:\/\/app\.test\/connect\/entree\?ticket=fmt_/),
      expires_in: 60,
    })
    expect(h.rateLimit).toHaveBeenCalledWith('partners:login-tickets:k1', 30, 60_000)
  })

  it('le ticket est haché en base, jamais stocké en clair', async () => {
    const res = await call()
    const { url } = await res.json()
    const raw = new URL(url).searchParams.get('ticket')!
    expect(raw).toMatch(/^fmt_/)
    const data = h.ticketCreate.mock.calls[0][0].data
    expect(data).toMatchObject({ ticketHash: hashToken(raw), apiKeyId: 'k1', linkId: 'l1' })
    expect(JSON.stringify(h.ticketCreate.mock.calls)).not.toContain(raw)
    expect(JSON.stringify([h.auditCreate.mock.calls, h.logError.mock.calls, h.logWarn.mock.calls])).not.toContain(raw)
  })

  it('audite LOGIN_TICKET_CREATED', async () => {
    await call()
    expect(h.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'LOGIN_TICKET_CREATED', actorType: 'PARTNER', partnerAppId: 'p1',
        vendorId: 'v1', linkId: 'l1', ip: '203.0.113.9', metadata: { passId: 't1' },
      }),
    })
  })

  it('clé absente → 401 invalid_key', async () => {
    await expectError(await call({}), 401, 'invalid_key')
    expect(h.ticketCreate).not.toHaveBeenCalled()
  })

  it('clé manuelle (sans partenaire) → 401 invalid_key', async () => {
    h.keyFind.mockResolvedValue(record({ partnerAppId: null, partnerApp: null, partnerLink: null }))
    await expectError(await call(), 401, 'invalid_key')
    expect(h.ticketCreate).not.toHaveBeenCalled()
  })

  it('clé révoquée → 401 invalid_key', async () => {
    h.keyFind.mockResolvedValue(record({ isActive: false }))
    await expectError(await call(), 401, 'invalid_key')
    expect(h.ticketCreate).not.toHaveBeenCalled()
  })

  it('partenaire suspendu → 403 partner_not_approved', async () => {
    h.keyFind.mockResolvedValue(record({ partnerApp: { id: 'p1', status: 'SUSPENDED' } }))
    await expectError(await call(), 403, 'partner_not_approved')
    expect(h.ticketCreate).not.toHaveBeenCalled()
  })

  it('limite atteinte → 429 rate_limited, Retry-After 60', async () => {
    h.rateLimit.mockResolvedValue(false)
    const res = await call()
    await expectError(res, 429, 'rate_limited')
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(h.ticketCreate).not.toHaveBeenCalled()
  })

  it('erreur base → 503 service_unavailable, no-store, Retry-After 30', async () => {
    h.ticketCreate.mockRejectedValue(new Error('db down'))
    const res = await call()
    await expectError(res, 503, 'service_unavailable')
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(h.logError).toHaveBeenCalled()
    expect(JSON.stringify(h.logError.mock.calls)).not.toContain(KEY)
  })
})
