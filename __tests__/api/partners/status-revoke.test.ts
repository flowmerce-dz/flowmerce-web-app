import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  keyFind:        vi.fn(),
  keyUpdateMany:  vi.fn(),
  linkFindUnique: vi.fn(),
  linkUpdateMany: vi.fn(),
  linkFindMany:   vi.fn(),
  codeDeleteMany: vi.fn(),
  auditCreate:    vi.fn(),
  rateLimit:      vi.fn(),
  freeUntil:      vi.fn(),
  logError:       vi.fn(),
  ensureSlug:     vi.fn(),
  portalVendor:   vi.fn(),
}))

vi.mock('@/lib/prisma', () => {
  const tx = {
    partnerLink:     { findUnique: h.linkFindUnique, updateMany: h.linkUpdateMany },
    partnerAuthCode: { deleteMany: h.codeDeleteMany },
    apiKey:          { updateMany: h.keyUpdateMany },
  }
  return {
    prisma: {
      apiKey:            { findUnique: h.keyFind },
      partnerLink:       { findMany: h.linkFindMany },
      partnerAuditEvent: { create: h.auditCreate },
      $transaction:      async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  }
})
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/partners/free-until', () => ({ getFreeUntil: () => h.freeUntil() }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test/' } }))
vi.mock('@/lib/services/public-slug', () => ({ ensureVendorPublicSlug: (...a: unknown[]) => h.ensureSlug(...a) }))
vi.mock('@/lib/services/public-return', () => ({ findPortalVendor: (...a: unknown[]) => h.portalVendor(...a) }))

import { GET } from '@/app/api/partners/status/route'
import { POST } from '@/app/api/partners/revoke/route'
import { revokeLink, listVendorLinks } from '@/lib/partners/links'
import { hashToken } from '@/lib/partners/crypto'

const KEY = 'flk_cle-partenaire'
const LINKED_AT = new Date('2026-11-01T10:00:00Z')

const record = (over: Record<string, unknown> = {}) => ({
  id: 'k1',
  key: hashToken(KEY),
  isActive: true,
  partnerAppId: 'p1',
  partnerApp: { id: 'p1', status: 'APPROVED' },
  partnerLink: { id: 'l1', partnerAppId: 'p1', vendorId: 'v1', status: 'ACTIVE', apiKeyId: 'k1', linkedAt: LINKED_AT },
  vendor: { id: 'v1', status: 'PENDING', user: { id: 'u1', role: 'VENDOR' } },
  ...over,
})

const headers = { authorization: `Bearer ${KEY}`, 'x-forwarded-for': '203.0.113.9' }
const getStatus = () => GET(new NextRequest('http://x/api/partners/status', { headers }))
const postRevoke = (body?: unknown) =>
  POST(new NextRequest('http://x/api/partners/revoke', {
    method: 'POST', headers, body: body ? JSON.stringify(body) : undefined,
  }))

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status)
  expect(res.headers.get('Cache-Control')).toBe('no-store')
  expect((await res.json()).code).toBe(code)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.keyFind.mockResolvedValue(record())
  h.linkFindUnique.mockResolvedValue({ partnerAppId: 'p1', vendorId: 'v1' })
  h.linkUpdateMany.mockResolvedValue({ count: 1 })
  h.keyUpdateMany.mockResolvedValue({ count: 1 })
  h.codeDeleteMany.mockResolvedValue({ count: 0 })
  h.auditCreate.mockResolvedValue({})
  h.rateLimit.mockResolvedValue(true)
  h.freeUntil.mockReturnValue(null)
  h.ensureSlug.mockResolvedValue('caba-store')
  h.portalVendor.mockResolvedValue({ status: 'open', vendorId: 'v1', companyName: 'Caba Store', providers: ['ZR_EXPRESS'] })
})

describe('GET /api/partners/status', () => {
  it('200 : corps exact, free_until null sans réglage, no-store', async () => {
    const res = await getStatus()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({
      partner: { status: 'APPROVED' },
      vendor: { id: 'v1', status: 'PENDING' },
      link: { status: 'ACTIVE', linked_at: '2026-11-01T10:00:00.000Z' },
      free_until: null,
      return_page: { url: 'https://app.test/r/caba-store', ready: true },
    })
    expect(h.rateLimit).toHaveBeenCalledWith('partners:status:k1', 120, 60_000)
    expect(h.ensureSlug).toHaveBeenCalledWith('v1')
    expect(h.portalVendor).toHaveBeenCalledWith('caba-store')
  })

  it('return_page.ready faux quand le portail est fermé (compte non approuvé ou aucun transporteur)', async () => {
    h.portalVendor.mockResolvedValue({ status: 'closed', companyName: 'Caba Store' })
    expect((await (await getStatus()).json()).return_page).toEqual({ url: 'https://app.test/r/caba-store', ready: false })
  })

  it('return_page null sans slug (vendeur introuvable)', async () => {
    h.ensureSlug.mockResolvedValue(null)
    expect((await (await getStatus()).json()).return_page).toBeNull()
    expect(h.portalVendor).not.toHaveBeenCalled()
  })

  it.each([
    ['attribution du slug', () => h.ensureSlug.mockRejectedValue(new Error('db down'))],
    ['état du portail',     () => h.portalVendor.mockRejectedValue(new Error('db down'))],
  ])('erreur sur %s : return_page null, journalisée, statut 200 inchangé', async (_label, fail) => {
    fail()
    const res = await getStatus()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ link: { status: 'ACTIVE' }, return_page: null })
    expect(h.logError).toHaveBeenCalledWith('partners-status.return_page_error', { err: 'db down' })
  })

  it('free_until renvoyé quand défini', async () => {
    h.freeUntil.mockReturnValue('2027-01-31')
    expect((await (await getStatus()).json()).free_until).toBe('2027-01-31')
  })

  it('401 invalid_key quand la clé est désactivée (après révocation)', async () => {
    h.keyFind.mockResolvedValue(record({ isActive: false }))
    await expectError(await getStatus(), 401, 'invalid_key')
  })

  it('429 rate_limited avec Retry-After', async () => {
    h.rateLimit.mockResolvedValue(false)
    const res = await getStatus()
    await expectError(res, 429, 'rate_limited')
    expect(res.headers.get('Retry-After')).toBe('60')
  })
})

describe('POST /api/partners/revoke', () => {
  it('200 { revoked: true } : lien révoqué, clés du couple désactivées, audit', async () => {
    const res = await postRevoke({ link_id: 'autre-lien' })
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({ revoked: true })
    expect(h.rateLimit).toHaveBeenCalledWith('partners:revoke:k1', 10, 60_000)
    // Le lien vient de la clé, jamais du corps de la requête.
    expect(h.linkUpdateMany).toHaveBeenCalledWith({
      where: { id: 'l1', status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: expect.any(Date) },
    })
    expect(h.keyUpdateMany).toHaveBeenCalledWith({
      where: { vendorId: 'v1', partnerAppId: 'p1', isActive: true },
      data: { isActive: false },
    })
    expect(h.auditCreate).toHaveBeenCalledTimes(1)
    expect(h.auditCreate.mock.calls[0][0].data).toMatchObject({
      action: 'LINK_REVOKED', actorType: 'PARTNER', actorId: 'p1',
      partnerAppId: 'p1', vendorId: 'v1', linkId: 'l1',
    })
  })

  it('après révocation, la clé désactivée est refusée par status (401)', async () => {
    await postRevoke()
    h.keyFind.mockResolvedValue(record({ isActive: false }))
    await expectError(await getStatus(), 401, 'invalid_key')
  })

  it('un lien déjà révoqué est refusé à l’authentification (401) sans écriture', async () => {
    h.keyFind.mockResolvedValue(record({
      isActive: false,
      partnerLink: { id: 'l1', partnerAppId: 'p1', vendorId: 'v1', status: 'REVOKED', apiKeyId: 'k1' },
    }))
    await expectError(await postRevoke(), 401, 'invalid_key')
    expect(h.linkUpdateMany).not.toHaveBeenCalled()
  })

  it('le vendeur A ne peut révoquer que son propre lien (clé de A, corps ignoré)', async () => {
    await postRevoke({ link_id: 'lien-de-B', vendor_id: 'vB' })
    expect(h.linkUpdateMany.mock.calls[0][0].where.id).toBe('l1')
    expect(h.keyUpdateMany.mock.calls[0][0].where.vendorId).toBe('v1')
  })

  it('429 rate_limited sans écriture', async () => {
    h.rateLimit.mockResolvedValue(false)
    const res = await postRevoke()
    await expectError(res, 429, 'rate_limited')
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(h.linkUpdateMany).not.toHaveBeenCalled()
  })

  it('503 service_unavailable si la base échoue, no-store', async () => {
    h.linkUpdateMany.mockRejectedValue(new Error('db down'))
    const res = await postRevoke()
    await expectError(res, 503, 'service_unavailable')
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(h.logError).toHaveBeenCalled()
  })
})

describe('revokeLink', () => {
  it('codes pas encore échangés supprimés, avant de toucher au lien (même ordre de verrous que l’échange)', async () => {
    expect(await revokeLink('l1', { type: 'VENDOR', id: 'u1' }, null)).toEqual({ revoked: true })
    expect(h.codeDeleteMany).toHaveBeenCalledWith({ where: { linkId: 'l1', usedAt: null } })
    expect(h.codeDeleteMany.mock.invocationCallOrder[0]).toBeLessThan(h.linkUpdateMany.mock.invocationCallOrder[0])
  })

  it('lien déjà révoqué : { revoked: false }, ni désactivation ni audit', async () => {
    h.linkUpdateMany.mockResolvedValue({ count: 0 })
    expect(await revokeLink('l1', { type: 'PARTNER', id: 'p1' }, null)).toEqual({ revoked: false })
    expect(h.keyUpdateMany).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  it('lien inconnu : { revoked: false }', async () => {
    h.linkFindUnique.mockResolvedValue(null)
    expect(await revokeLink('nope', { type: 'ADMIN' }, null)).toEqual({ revoked: false })
    expect(h.auditCreate).not.toHaveBeenCalled()
  })
})

describe('listVendorLinks', () => {
  it('tri par linkedAt desc, sélection sans secret ni clientId', async () => {
    h.linkFindMany.mockResolvedValue([])
    await listVendorLinks('v1')
    const arg = h.linkFindMany.mock.calls[0][0]
    // Un lien jamais activé (consentement sans échange) n'est pas présenté comme « déconnecté ».
    expect(arg.where).toEqual({ vendorId: 'v1', NOT: { status: 'REVOKED', revokedAt: null } })
    expect(arg.orderBy).toEqual({ linkedAt: 'desc' })
    expect(Object.keys(arg.select).sort()).toEqual(
      ['externalVendorId', 'id', 'lastUsedAt', 'linkedAt', 'partnerApp', 'revokedAt', 'status'])
    expect(Object.keys(arg.select.partnerApp.select).sort()).toEqual(
      ['id', 'logoUrl', 'name', 'status', 'website'])
    expect(JSON.stringify(arg)).not.toMatch(/secretHash|clientId/)
  })
})
