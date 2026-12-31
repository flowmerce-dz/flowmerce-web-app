// /api/fraud/report-refusal — le refus de livraison est un évènement primaire.
//
// La route exigeait une trace préalable (Claim ou ReturnSession) de la commande
// chez le vendeur signalant. Or un refus à la livraison arrive AVANT toute
// réclamation : le seul moyen de le signaler était d'ouvrir un litige fictif.
// La trace qualifie désormais le signalement au lieu d'y donner accès, et
// l'anti-empoisonnement repose sur l'imputabilité, l'idempotence et un quota.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { REFUSAL_REASONS } from '@/lib/refusal-rules'

const mockPrisma = {
  claim:         { findMany: vi.fn() },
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
  mockPrisma.claim.findMany.mockResolvedValue([])
  keyRecord.partnerAppId = null
  mockAuth.validateApiKey.mockResolvedValue({ ok: true, keyRecord })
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
      expect.objectContaining({ vendorId: 'vendor-1', orderId: 'CMD-1', claimId: undefined, claimIds: [] }),
    )
  })

  it('marque le signalement vérifié quand une trace existe', async () => {
    mockPrisma.claim.findMany.mockResolvedValue([{
      id: 'claim-1', customerEmail: 'client@example.com', customerPhone: '0555112233',
    }])

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res  = await POST(requete(corps))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.verified).toBe(true)
    expect(mockFraud.reportRefusal).toHaveBeenCalledWith(
      expect.objectContaining({ claimId: 'claim-1', claimIds: ['claim-1'] }),
    )
  })

  it('refuse un identifiant qui ne correspond pas à la commande tracée', async () => {
    mockPrisma.claim.findMany.mockResolvedValue([{
      id: 'claim-1', customerEmail: 'autre@example.com', customerPhone: null,
    }])

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res = await POST(requete(corps))

    expect(res.status).toBe(422)
    expect(mockFraud.reportRefusal).not.toHaveBeenCalled()
  })

  it('plafonne les nouveaux signalements par un quota vendeur', async () => {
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
    ['un lien de retour', null, { id: 's-1', customerEmail: 'client@example.com', customerPhone: '0555112233' }],
    ['une réclamation du même client', { id: 'c-1', customerEmail: 'client@example.com', customerPhone: '0555112233' }, null],
  ])('%s ne dispense pas du quota : le vendeur peut le créer lui-même', async (_label, claim, session) => {
    mockPrisma.claim.findMany.mockResolvedValue(claim ? [claim] : [])
    mockPrisma.returnSession.findFirst.mockResolvedValue(session)
    mockRateLimit.checkRateLimit.mockResolvedValue(false)

    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    const res = await POST(requete(corps))

    expect(res.status).toBe(429)
    expect(mockRateLimit.checkRateLimit).toHaveBeenCalledTimes(1)
    expect(mockFraud.reportRefusal).not.toHaveBeenCalled()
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

  describe('plusieurs réclamations pour la commande', () => {
    const claimsOfOrder = [
      { id: 'claim-old', customerEmail: 'client@example.com', customerPhone: '0555112233' },
      { id: 'claim-new', customerEmail: 'client@example.com', customerPhone: '0555112233' },
    ]

    it('lit toutes les réclamations, dans un ordre stable', async () => {
      mockPrisma.claim.findMany.mockResolvedValue(claimsOfOrder)
      const { POST } = await import('@/app/api/fraud/report-refusal/route')
      await POST(requete(corps))

      expect(mockPrisma.claim.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where:   { vendorId: 'vendor-1', orderId: 'CMD-1' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }))
    })

    it('applique le refus à toutes : un seul signalement, rattaché à chacune', async () => {
      mockPrisma.claim.findMany.mockResolvedValue(claimsOfOrder)
      const { POST } = await import('@/app/api/fraud/report-refusal/route')
      const res = await POST(requete(corps))

      expect(res.status).toBe(200)
      expect((await res.json()).verified).toBe(true)
      expect(mockFraud.reportRefusal).toHaveBeenCalledTimes(1)
      expect(mockFraud.reportRefusal).toHaveBeenCalledWith(expect.objectContaining({
        orderId:  'CMD-1',
        claimId:  'claim-old',
        claimIds: ['claim-old', 'claim-new'],
      }))
    })

    it('identifiant contrôlé contre chacune : une seule divergence suffit à refuser', async () => {
      mockPrisma.claim.findMany.mockResolvedValue([
        claimsOfOrder[0],
        { id: 'claim-new', customerEmail: 'autre@example.com', customerPhone: null },
      ])
      const { POST } = await import('@/app/api/fraud/report-refusal/route')
      const res = await POST(requete(corps))

      expect(res.status).toBe(422)
      expect(mockFraud.reportRefusal).not.toHaveBeenCalled()
    })

    it('téléphone divergent sur la seconde réclamation : refusé', async () => {
      mockPrisma.claim.findMany.mockResolvedValue([
        claimsOfOrder[0],
        { id: 'claim-new', customerEmail: null, customerPhone: '0666000000' },
      ])
      const { POST } = await import('@/app/api/fraud/report-refusal/route')
      expect((await POST(requete(corps))).status).toBe(422)
    })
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

  it('refuse un order_id trop long', async () => {
    const { POST } = await import('@/app/api/fraud/report-refusal/route')

    expect((await POST(requete({ ...corps, order_id: 'C'.repeat(201) }))).status).toBe(422)
    expect(mockFraud.reportRefusal).not.toHaveBeenCalled()
  })

  describe('motif, colis confirmé, accord du client', () => {
    const send = async (over: Record<string, unknown>) => {
      const { POST } = await import('@/app/api/fraud/report-refusal/route')
      return POST(requete({ ...corps, ...over }))
    }
    const recorded = () => mockFraud.reportRefusal.mock.calls[0][0]

    it.each(REFUSAL_REASONS)('%s : accepté avec parcel_confirmed, refusé sans', async (code) => {
      for (const parcel_confirmed of [undefined, false, 'true', 1]) {
        const res = await send({ refusal_reason: code, parcel_confirmed })
        expect(res.status).toBe(422)
        expect((await res.json()).error).toContain('parcel_confirmed')
      }
      // Refusé avant le quota : corriger l'appel ne coûte rien.
      expect(mockRateLimit.checkRateLimit).not.toHaveBeenCalled()
      expect(mockFraud.reportRefusal).not.toHaveBeenCalled()

      expect((await send({ refusal_reason: code, parcel_confirmed: true })).status).toBe(200)
      expect(recorded()).toMatchObject({ reasonCode: code, sharingConsent: false })
    })

    it('UNREACHABLE : le message demande un colis revenu', async () => {
      expect((await (await send({ refusal_reason: 'UNREACHABLE' })).json()).error).toContain('vous est revenu')
    })

    it.each([[true, true], ['true', false], [1, false], [false, false], [undefined, false], [null, false]])(
      'sharing_consent %s : accord = %s', async (sharing_consent, expected) => {
        await send({ refusal_reason: 'ORDER_DENIED', parcel_confirmed: true, sharing_consent })
        expect(recorded().sharingConsent).toBe(expected)
      })

    it.each([undefined, null, '', 'Colis refusé par le client', 'Client absent ou injoignable', 'refused_no_reason', 'UNSPECIFIED', 12, {}])(
      'ancien appel ou code inconnu (%s) : 200, non précisé, jamais partagé, texte non transmis', async (refusal_reason) => {
        const res = await send({ refusal_reason, sharing_consent: true })
        expect(res.status).toBe(200)
        expect(Object.keys(await res.json()).sort()).toEqual([
          'alreadyReported', 'distinctVendors', 'newFraudScore', 'ok', 'reportedAt', 'totalRefusals', 'verified',
        ])
        expect(recorded()).toEqual({
          vendorId: 'vendor-1', orderId: 'CMD-1', customerEmail: 'client@example.com', customerPhone: '0555112233',
          claimId: undefined, claimIds: [], reasonCode: 'UNSPECIFIED', sharingConsent: false,
        })
      })
  })

  it('téléphone écrit autrement que dans la commande : même client', async () => {
    mockPrisma.claim.findMany.mockResolvedValue([{ id: 'c-1', customerEmail: null, customerPhone: '+213 555 11 22 33' }])
    const { POST } = await import('@/app/api/fraud/report-refusal/route')
    expect((await POST(requete(corps))).status).toBe(200)
  })
})

describe('GET /api/fraud/report-refusal', () => {
  const lecture = (query: string) =>
    new NextRequest(`http://localhost:3000/api/fraud/report-refusal${query}`, { headers: { 'x-api-key': 'flw_test' } })

  it('rend les seules commandes signalées par ce vendeur', async () => {
    mockPrisma.refusalReport.findMany.mockResolvedValue([
      { orderId: 'CMD-1', reasonCode: 'ORDER_DENIED', createdAt: REPORTED_AT },
      { orderId: 'CMD-2', reasonCode: 'UNSPECIFIED', createdAt: REPORTED_AT },
    ])
    const { GET } = await import('@/app/api/fraud/report-refusal/route')
    const res = await GET(lecture('?order_id=CMD-1&order_id=CMD-2&order_id=CMD-1'))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok:      true,
      reports: [
        { orderId: 'CMD-1', reportedAt: REPORTED_AT.toISOString(), refusalReason: 'ORDER_DENIED' },
        { orderId: 'CMD-2', reportedAt: REPORTED_AT.toISOString(), refusalReason: null },
      ],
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
