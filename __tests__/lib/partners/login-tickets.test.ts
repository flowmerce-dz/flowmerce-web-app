import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  ticketCreate:     vi.fn(),
  ticketFind:       vi.fn(),
  ticketUpdateMany: vi.fn(),
  linkFind:         vi.fn(),
  linkUpdate:       vi.fn(),
  keyFind:          vi.fn(),
  auditCreate:      vi.fn(),
  logError:         vi.fn(),
  logWarn:          vi.fn(),
  logInfo:          vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerLoginTicket: { create: h.ticketCreate, findUnique: h.ticketFind, updateMany: h.ticketUpdateMany },
    partnerLink:        { findUnique: h.linkFind, update: h.linkUpdate },
    apiKey:             { findUnique: h.keyFind },
    partnerAuditEvent:  { create: h.auditCreate },
  },
}))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: h.logWarn, info: h.logInfo } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import { consumeLoginTicket, createLoginTicket } from '@/lib/partners/login-tickets'
import { env } from '@/lib/env'
import { hashToken } from '@/lib/partners/crypto'

const RAW = 'fmt_ticket-brut'

const partnerApp = (over: Record<string, unknown> = {}) => ({ id: 'p1', status: 'APPROVED', ...over })

const freshLink = (over: Record<string, unknown> = {}) => ({
  id: 'l1', partnerAppId: 'p1', vendorId: 'v1', status: 'ACTIVE', apiKeyId: 'k1',
  partnerApp: partnerApp(),
  vendor: {
    id: 'v1', status: 'PENDING',
    user: { id: 'u1', email: 'vendeur@shop.dz', name: 'Amine', role: 'VENDOR' },
  },
  ...over,
})

const ticket = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  ticketHash: hashToken(RAW),
  apiKeyId: 'k1',
  linkId: 'l1',
  expiresAt: new Date(Date.now() + 60_000),
  usedAt: null,
  link: { id: 'l1', partnerAppId: 'p1', vendorId: 'v1', status: 'ACTIVE', apiKeyId: 'k1', partnerApp: partnerApp() },
  ...over,
})

const auditActions = () => h.auditCreate.mock.calls.map((c) => c[0].data.action)

beforeEach(() => {
  vi.clearAllMocks()
  h.ticketCreate.mockResolvedValue({ id: 't1' })
  h.ticketFind.mockResolvedValue(ticket())
  h.ticketUpdateMany.mockResolvedValue({ count: 1 })
  h.linkFind.mockResolvedValue(freshLink())
  h.linkUpdate.mockResolvedValue({})
  h.keyFind.mockResolvedValue({ id: 'k1', isActive: true })
  h.auditCreate.mockResolvedValue({})
})

describe('createLoginTicket', () => {
  const ctx = {
    apiKey: { id: 'k1' },
    link:   { id: 'l1', partnerAppId: 'p1', vendorId: 'v1' },
  } as Parameters<typeof createLoginTicket>[0]

  it('crée un ticket haché de 60 s et renvoie l’URL d’entrée', async () => {
    const before = Date.now()
    const r = await createLoginTicket(ctx, '203.0.113.9')

    expect(r.expiresIn).toBe(60)
    const m = /^https:\/\/app\.test\/connect\/entree\?ticket=(fmt_[A-Za-z0-9_-]{43})$/.exec(r.url)
    expect(m).not.toBeNull()
    const raw = m![1]

    const data = h.ticketCreate.mock.calls[0][0].data
    expect(data).toEqual({
      ticketHash: hashToken(raw),
      apiKeyId:   'k1',
      linkId:     'l1',
      expiresAt:  expect.any(Date),
    })
    const ttl = data.expiresAt.getTime() - before
    expect(ttl).toBeGreaterThanOrEqual(60_000)
    expect(ttl).toBeLessThan(61_000)
    expect(JSON.stringify(h.ticketCreate.mock.calls)).not.toContain(raw)
  })

  it('URL bien formée même si NEXT_PUBLIC_BASE_URL se termine par / (pas de //)', async () => {
    const mutable = env as { NEXT_PUBLIC_BASE_URL: string }
    mutable.NEXT_PUBLIC_BASE_URL = 'https://app.test/'
    try {
      const r = await createLoginTicket(ctx, null)
      expect(r.url).toMatch(/^https:\/\/app\.test\/connect\/entree\?ticket=fmt_[A-Za-z0-9_-]{43}$/)
    } finally {
      mutable.NEXT_PUBLIC_BASE_URL = 'https://app.test'
    }
  })

  it('audite LOGIN_TICKET_CREATED sans le ticket', async () => {
    const r = await createLoginTicket(ctx, '203.0.113.9')
    const raw = new URL(r.url).searchParams.get('ticket')!
    expect(h.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action:       'LOGIN_TICKET_CREATED',
        actorType:    'PARTNER',
        actorId:      'p1',
        partnerAppId: 'p1',
        vendorId:     'v1',
        linkId:       'l1',
        ip:           '203.0.113.9',
        metadata:     { passId: 't1' },
      }),
    })
    expect(JSON.stringify(h.auditCreate.mock.calls)).not.toContain(raw)
  })
})

describe('consumeLoginTicket', () => {
  it('succès : consomme, relit, renvoie l’utilisateur et le lien', async () => {
    const r = await consumeLoginTicket(RAW)
    expect(r).toEqual({
      ok: true,
      user: {
        id: 'u1', email: 'vendeur@shop.dz', name: 'Amine', role: 'VENDOR',
        vendorId: 'v1', vendorStatus: 'PENDING',
      },
      partnerAppId: 'p1',
      linkId: 'l1',
    })

    expect(h.ticketFind).toHaveBeenCalledWith({
      where:   { ticketHash: hashToken(RAW) },
      include: { link: { include: { partnerApp: true } } },
    })
    expect(h.ticketUpdateMany).toHaveBeenCalledWith({
      where: { id: 't1', usedAt: null, expiresAt: { gt: expect.any(Date) } },
      data:  { usedAt: expect.any(Date) },
    })
    expect(h.keyFind).toHaveBeenCalledWith({ where: { id: 'k1' } })
    expect(h.linkFind).toHaveBeenCalledWith({
      where:   { id: 'l1' },
      include: { partnerApp: true, vendor: { include: { user: true } } },
    })
    expect(h.linkUpdate).toHaveBeenCalledWith({ where: { id: 'l1' }, data: { lastUsedAt: expect.any(Date) } })

    expect(h.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action:       'LOGIN_TICKET_USED',
        actorType:    'VENDOR',
        actorId:      'u1',
        partnerAppId: 'p1',
        vendorId:     'v1',
        linkId:       'l1',
        metadata:     { passId: 't1' },
      }),
    })
  })

  it('relit l’état APRÈS la consommation', async () => {
    await consumeLoginTicket(RAW)
    const consumedAt = h.ticketUpdateMany.mock.invocationCallOrder[0]
    expect(h.keyFind.mock.invocationCallOrder[0]).toBeGreaterThan(consumedAt)
    expect(h.linkFind.mock.invocationCallOrder[0]).toBeGreaterThan(consumedAt)
  })

  it('ticket inconnu → invalid, sans écriture', async () => {
    h.ticketFind.mockResolvedValue(null)
    expect(await consumeLoginTicket(RAW)).toEqual({ ok: false, reason: 'invalid' })
    expect(h.ticketUpdateMany).not.toHaveBeenCalled()
    expect(h.linkUpdate).not.toHaveBeenCalled()
  })

  it('ticket expiré → expired, sans consommation', async () => {
    h.ticketFind.mockResolvedValue(ticket({ expiresAt: new Date(Date.now() - 1) }))
    expect(await consumeLoginTicket(RAW)).toEqual({ ok: false, reason: 'expired' })
    expect(h.ticketUpdateMany).not.toHaveBeenCalled()
    expect(auditActions()).toEqual(['LOGIN_TICKET_REJECTED'])
    expect(h.auditCreate.mock.calls[0][0].data).toMatchObject({
      actorType: 'SYSTEM', partnerAppId: 'p1', vendorId: 'v1', linkId: 'l1', metadata: { reason: 'expired' },
    })
  })

  it('ticket déjà utilisé → used, sans consommation', async () => {
    h.ticketFind.mockResolvedValue(ticket({ usedAt: new Date(Date.now() - 5_000) }))
    expect(await consumeLoginTicket(RAW)).toEqual({ ok: false, reason: 'used' })
    expect(h.ticketUpdateMany).not.toHaveBeenCalled()
    expect(h.auditCreate.mock.calls[0][0].data).toMatchObject({
      action: 'LOGIN_TICKET_REJECTED', metadata: { reason: 'used' },
    })
  })

  it('course perdue (count 0) → used, aucune relecture', async () => {
    h.ticketUpdateMany.mockResolvedValue({ count: 0 })
    expect(await consumeLoginTicket(RAW)).toEqual({ ok: false, reason: 'used' })
    expect(h.keyFind).not.toHaveBeenCalled()
    expect(h.linkFind).not.toHaveBeenCalled()
    expect(h.linkUpdate).not.toHaveBeenCalled()
  })

  it('10 consommations simultanées → exactement un succès', async () => {
    h.ticketUpdateMany.mockReset()
    h.ticketUpdateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 })

    const results = await Promise.all(Array.from({ length: 10 }, () => consumeLoginTicket(RAW)))

    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => !r.ok && r.reason === 'used')).toHaveLength(9)
    expect(h.ticketUpdateMany).toHaveBeenCalledTimes(10)
    expect(auditActions().filter((a) => a === 'LOGIN_TICKET_USED')).toHaveLength(1)
  })

  it('lien révoqué entre la création et l’usage → revoked, ticket brûlé', async () => {
    h.linkFind.mockResolvedValue(freshLink({ status: 'REVOKED' }))
    expect(await consumeLoginTicket(RAW)).toEqual({ ok: false, reason: 'revoked' })
    expect(h.ticketUpdateMany).toHaveBeenCalledTimes(1)
    expect(h.linkUpdate).not.toHaveBeenCalled()
    expect(auditActions()).toEqual(['LOGIN_TICKET_REJECTED'])
    expect(h.auditCreate.mock.calls[0][0].data).toMatchObject({ actorType: 'SYSTEM', metadata: { reason: 'revoked' } })
  })

  it.each([
    ['clé supprimée', () => h.keyFind.mockResolvedValue(null)],
    ['clé désactivée', () => h.keyFind.mockResolvedValue({ id: 'k1', isActive: false })],
    ['lien supprimé', () => h.linkFind.mockResolvedValue(null)],
    ['clé remplacée sur le lien', () => h.linkFind.mockResolvedValue(freshLink({ apiKeyId: 'k2' }))],
    ['partenaire suspendu', () => h.linkFind.mockResolvedValue(freshLink({ partnerApp: partnerApp({ status: 'SUSPENDED' }) }))],
  ])('%s → revoked, ticket brûlé', async (_n, arrange) => {
    arrange()
    expect(await consumeLoginTicket(RAW)).toEqual({ ok: false, reason: 'revoked' })
    expect(h.ticketUpdateMany).toHaveBeenCalledTimes(1)
    expect(h.linkUpdate).not.toHaveBeenCalled()
  })

  it('compte ADMIN → revoked', async () => {
    const link = freshLink()
    link.vendor.user.role = 'ADMIN'
    h.linkFind.mockResolvedValue(link)
    expect(await consumeLoginTicket(RAW)).toEqual({ ok: false, reason: 'revoked' })
    expect(auditActions()).toEqual(['LOGIN_TICKET_REJECTED'])
  })

  it('vendeur suspendu : la session s’ouvre avec son statut (écran bloqué existant)', async () => {
    const link = freshLink()
    link.vendor.status = 'REJECTED'
    h.linkFind.mockResolvedValue(link)
    const r = await consumeLoginTicket(RAW)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.user.vendorStatus).toBe('REJECTED')
  })

  it('ne journalise ni n’audite jamais le ticket brut', async () => {
    await consumeLoginTicket(RAW)
    h.ticketFind.mockResolvedValue(null)
    await consumeLoginTicket(RAW)
    const all = JSON.stringify([
      h.logError.mock.calls, h.logWarn.mock.calls, h.logInfo.mock.calls, h.auditCreate.mock.calls,
    ])
    expect(all).not.toContain(RAW)
  })
})
