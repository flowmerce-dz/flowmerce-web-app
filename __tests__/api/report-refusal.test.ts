// /api/fraud/report-refusal — le refus de livraison est un évènement primaire.
//
// La route exigeait une trace préalable (Claim ou ReturnSession) de la commande
// chez le vendeur signalant. Or un refus à la livraison arrive AVANT toute
// réclamation : le seul moyen de le signaler était d'ouvrir un litige fictif.
// La trace qualifie désormais le signalement au lieu d'y donner accès, et
// l'anti-empoisonnement repose sur l'imputabilité, l'idempotence et un quota.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mockPrisma = {
  claim:         { findFirst: vi.fn() },
  returnSession: { findFirst: vi.fn() },
  refusalReport: { findUnique: vi.fn(), findMany: vi.fn() },
}

const mockFraud = { reportRefusal: vi.fn(), cancelRefusal: vi.fn() }
const mockRateLimit = { checkRateLimit: vi.fn() }

const keyRecord = { id: 'key-1', vendorId: 'vendor-1', partnerAppId: null as string | null, vendor: { status: 'APPROVED' } }
const REPORTED_AT = new Date('2026-12-23T10:00:00.000Z')

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/fraud-score', () => mockFraud)
vi.mock('@/lib/rate-limit', () => mockRateLimit)
const mockAuth = { validateApiKey: vi.fn() }
vi.mock('@/lib/api-key-auth', () => mockAuth)
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

function requete(body: Record<string, unknown>) {
  return new NextRequest('http://localhost:3000/api/fraud/report-refusal', {
    method:  'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'flw_test' },
    body:    JSON.stringify(body),
  })
}

const corps = {
  customer_email: 'client@example.com',
  customer_phone: '0555112233',
  order_id:       'CMD-1',
  refusal_reason: 'Client absent',
}

beforeEach(() => {
  vi.clearAllMocks()
  keyRecord.partnerAppId = null
  mockAuth.validateApiKey.mockResolvedValue({ ok: true, keyRecord })
  mockPrisma.claim.findFirst.mockResolvedValue(null)
  mockPrisma.returnSession.findFirst.mockResolvedValue(null)
  mockPrisma.refusalReport.findUnique.mockResolvedValue(null)
  mockRateLimit.checkRateLimit.mockResolvedValue(true)
  mockFraud.reportRefusal.mockResolvedValue({
    alreadyReported: false, reportedAt: REPORTED_AT, newFraudScore: 10, distinctVendors: 1, totalRefusals: 1,
  })
})

describe('POST /api/fraud/report-refusal', () => {
  it('accepte un refus sans réclamation ni session de retour préalable', async () => {
    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res  = await POST(requete(corps))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.verified).toBe(false)
    expect(mockFraud.reportRefusal).toHaveBeenCalledWith(
      expect.objectContaining({ vendorId: 'vendor-1', orderId: 'CMD-1', claimId: undefined }),
    )
  })

  it('marque le signalement vérifié quand une trace existe', async () => {
    mockPrisma.claim.findFirst.mockResolvedValue({
      id: 'claim-1', customerEmail: 'client@example.com', customerPhone: '0555112233',
    })

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res  = await POST(requete(corps))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.verified).toBe(true)
    expect(mockRateLimit.checkRateLimit).not.toHaveBeenCalled()
    expect(mockFraud.reportRefusal).toHaveBeenCalledWith(
      expect.objectContaining({ claimId: 'claim-1' }),
    )
  })

  it('refuse un identifiant qui ne correspond pas à la commande tracée', async () => {
    mockPrisma.claim.findFirst.mockResolvedValue({
      id: 'claim-1', customerEmail: 'autre@example.com', customerPhone: null,
    })

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res = await POST(requete(corps))

    expect(res.status).toBe(422)
    expect(mockFraud.reportRefusal).not.toHaveBeenCalled()
  })

  it('plafonne les signalements non tracés par un quota vendeur', async () => {
    mockRateLimit.checkRateLimit.mockResolvedValue(false)

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res = await POST(requete(corps))

    expect(res.status).toBe(429)
    expect(mockRateLimit.checkRateLimit).toHaveBeenCalledWith(
      'refusal:vendor-1', expect.any(Number), expect.any(Number),
    )
    expect(mockFraud.reportRefusal).not.toHaveBeenCalled()
  })

  it.each([
    ['un lien de retour seul (le vendeur le crée lui-même)', null, { id: 's-1', customerEmail: 'client@example.com', customerPhone: '0555112233' }, true],
    ['une réclamation sans téléphone, avec un téléphone envoyé', { id: 'c-1', customerEmail: 'client@example.com', customerPhone: null }, null, true],
    ['une réclamation avec le même client', { id: 'c-1', customerEmail: 'client@example.com', customerPhone: '0555112233' }, null, false],
  ])('quota : %s', async (_label, claim, session, counted) => {
    mockPrisma.claim.findFirst.mockResolvedValue(claim)
    mockPrisma.returnSession.findFirst.mockResolvedValue(session)
    mockRateLimit.checkRateLimit.mockResolvedValue(false)

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res = await POST(requete(corps))

    expect(res.status).toBe(counted ? 429 : 200)
    expect(mockRateLimit.checkRateLimit).toHaveBeenCalledTimes(counted ? 1 : 0)
    expect(mockFraud.reportRefusal).toHaveBeenCalledTimes(counted ? 0 : 1)
  })

  it('ne consomme pas le quota pour un rejeu de la même commande', async () => {
    mockPrisma.refusalReport.findUnique.mockResolvedValue({ id: 'report-1' })
    mockFraud.reportRefusal.mockResolvedValue({
      alreadyReported: true, reportedAt: REPORTED_AT, newFraudScore: 10, distinctVendors: 1, totalRefusals: 1,
    })

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res  = await POST(requete(corps))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.alreadyReported).toBe(true)
    expect(mockRateLimit.checkRateLimit).not.toHaveBeenCalled()
  })

  it('exige order_id et un identifiant client', async () => {
    const { POST } = await import('@/app/api/fraud/report-refusal/route')

    const sansOrder = await POST(requete({ customer_email: 'a@b.com' }))
    expect(sansOrder.status).toBe(422)

    const sansClient = await POST(requete({ order_id: 'CMD-2' }))
    expect(sansClient.status).toBe(422)
  })

  it('rend la date du signalement', async () => {
    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const body = await (await POST(requete(corps))).json()

    expect(body.reportedAt).toBe(REPORTED_AT.toISOString())
  })

  it("app d'une plateforme : quota propre à la plateforme, plus large que celui d'une clé manuelle", async () => {
    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    await POST(requete(corps))
    keyRecord.partnerAppId = 'app-1'
    await POST(requete(corps))

    const [manual, partner] = mockRateLimit.checkRateLimit.mock.calls
    expect(manual).toEqual(['refusal:vendor-1', 30, 24 * 60 * 60 * 1000])
    expect(partner).toEqual(['refusal:vendor-1:app-1', 200, 24 * 60 * 60 * 1000])
  })

  it('refuse un order_id trop long, coupe un motif trop long', async () => {
    const { POST } = await import('@/app/api/fraud/report-refusal/route')

    expect((await POST(requete({ ...corps, order_id: 'C'.repeat(201) }))).status).toBe(422)
    expect(mockFraud.reportRefusal).not.toHaveBeenCalled()

    expect((await POST(requete({ ...corps, refusal_reason: 'x'.repeat(900) }))).status).toBe(200)
    expect(mockFraud.reportRefusal.mock.calls[0][0].reason).toHaveLength(500)
  })
})

describe('GET /api/fraud/report-refusal', () => {
  const lecture = (query: string) =>
    new NextRequest(`http://localhost:3000/api/fraud/report-refusal${query}`, { headers: { 'x-api-key': 'flw_test' } })

  it('rend les seules commandes signalées par ce vendeur', async () => {
    mockPrisma.refusalReport.findMany.mockResolvedValue([
      { orderId: 'CMD-1', reason: 'Client absent', createdAt: REPORTED_AT },
    ])
    const { GET } = await import('@/app/api/fraud/report-refusal/route')
    const res = await GET(lecture('?order_id=CMD-1&order_id=CMD-2&order_id=CMD-1'))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok:      true,
      reports: [{ orderId: 'CMD-1', reportedAt: REPORTED_AT.toISOString(), refusalReason: 'Client absent' }],
    })
    expect(mockPrisma.refusalReport.findMany.mock.calls[0][0].where).toEqual({
      vendorId: 'vendor-1', orderId: { in: ['CMD-1', 'CMD-2'] },
    })
  })

  it('refuse une lecture sans commande, trop longue, ou sans clé valable', async () => {
    const { GET } = await import('@/app/api/fraud/report-refusal/route')
    const many = Array.from({ length: 51 }, (_, i) => `order_id=C${i}`).join('&')

    expect((await GET(lecture(''))).status).toBe(422)
    expect((await GET(lecture(`?${many}`))).status).toBe(422)
    expect((await GET(lecture(`?order_id=${'C'.repeat(201)}`))).status).toBe(422)

    mockAuth.validateApiKey.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) })
    expect((await GET(lecture('?order_id=CMD-1'))).status).toBe(401)
    expect(mockPrisma.refusalReport.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/fraud/report-refusal/cancel', () => {
  const annulation = (body: string) =>
    new NextRequest('http://localhost:3000/api/fraud/report-refusal/cancel', {
      method:  'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer flk_test' },
      body,
    })

  it.each([true, false])('annule le signalement de ce vendeur (déjà signalée : %s)', async (cancelled) => {
    mockFraud.cancelRefusal.mockResolvedValue(cancelled)
    const { POST } = await import('@/app/api/fraud/report-refusal/cancel/route')
    const res = await POST(annulation(JSON.stringify({ order_id: ' CMD-1 ' })))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, cancelled })
    expect(mockAuth.validateApiKey).toHaveBeenCalledWith('flk_test')
    expect(mockFraud.cancelRefusal).toHaveBeenCalledExactlyOnceWith('vendor-1', 'CMD-1')
  })

  it('refuse un corps illisible, sans commande, ou une clé refusée', async () => {
    const { POST } = await import('@/app/api/fraud/report-refusal/cancel/route')

    expect((await POST(annulation('{'))).status).toBe(400)
    expect((await POST(annulation('null'))).status).toBe(422)
    expect((await POST(annulation('{}'))).status).toBe(422)

    mockAuth.validateApiKey.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) })
    expect((await POST(annulation('{"order_id":"CMD-1"}'))).status).toBe(403)
    expect(mockFraud.cancelRefusal).not.toHaveBeenCalled()
  })
})
