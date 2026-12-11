// POST /api/v1/returns avec un marchand connecté à Yalidine.
//
// Chaîne réelle : route → submitReturn → vérification du colis → client
// Yalidine. Seuls sont simulés : Yalidine (faux serveur derrière `fetch`),
// la lecture des identifiants chiffrés, la base (ingestClaim) et les services
// annexes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from '../lib/delivery/fake-yalidine'

const { mockValidateApiKey, mockCheckRateLimit, mockIngestClaim, mockCreds, mockMarkUnverified, mockIntegrations } = vi.hoisted(() => ({
  mockIntegrations:   vi.fn(),
  mockValidateApiKey: vi.fn(),
  mockCheckRateLimit: vi.fn(),
  mockIngestClaim:    vi.fn(),
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
}))

vi.mock('@/lib/api-key-auth', () => ({ validateApiKey: mockValidateApiKey }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    returnSession:       { findUnique: vi.fn(), update: vi.fn() },
    // Intégrations actives du marchand (règle du téléphone, lib/delivery/customer-phone).
    deliveryIntegration: { findMany: mockIntegrations },
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mockCheckRateLimit }))
vi.mock('@/lib/services/claim-ingestion', () => ({ ingestClaim: mockIngestClaim }))
vi.mock('@/lib/services/ml', () => ({ buildMLPayload: (i: Record<string, unknown>) => i }))
vi.mock('@/lib/telegram/links', () => ({ createClaimLinkUrl: vi.fn().mockResolvedValue(null) }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: mockMarkUnverified }))

const ORDER  = 'CMD-2026-0042'
const vendor = { id: 'v_1', companyName: 'Caba Store', website: null, status: 'APPROVED', returnPolicy: null }
const ANSWERS: Record<string, unknown> = {
  order_id:           ORDER,
  customer_name:      'Ahmed Benali',
  customer_email:     'ahmed@exemple.com',
  customer_phone:     '0555 12 34 56',
  product_name:       'Nike Air Max',
  order_date:         '2026-11-20',
  reason:             'Produit défectueux',
  desired_resolution: 'EXCHANGE',
  data_consent:       true,
}

let yal: ReturnType<typeof createFakeYalidine>

beforeEach(() => {
  vi.clearAllMocks()
  yal = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(yal.fetch))
  mockValidateApiKey.mockResolvedValue({ ok: true, keyRecord: { id: 'k_1', key: 'hash', vendorId: 'v_1', vendor } })
  mockCheckRateLimit.mockResolvedValue(true)
  mockIntegrations.mockResolvedValue([{ provider: 'YALIDINE' }])
  mockCreds.mockImplementation(async (_v: string, provider: string) =>
    provider === 'YALIDINE'
      ? { ok: true, credentials: { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN } }
      : { ok: false, reason: 'not_connected' })
  mockMarkUnverified.mockResolvedValue(undefined)
  mockIngestClaim.mockResolvedValue({
    ok: true,
    claim: { id: 'claim_1', status: 'PENDING', type: 'EXCHANGE', createdAt: new Date(), aiDecision: null, fraudScore: 0, autoApproved: false, autoRejected: false, policyRejected: false },
    customerPastReturns: 0,
  })
})
afterEach(() => vi.unstubAllGlobals())

async function merchant(answers: Record<string, unknown> = {}) {
  const { POST } = await import('@/app/api/v1/returns/route')
  return POST(new NextRequest('http://localhost:3000/api/v1/returns', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', authorization: 'Bearer flk_test' },
    body:    JSON.stringify({ orderId: ORDER, productId: 'prod_1', answers: { ...ANSWERS, ...answers } }),
  }))
}

describe('POST /api/v1/returns — marchand connecté à Yalidine', () => {
  it('colis livré → 201, VERIFIED, provider YALIDINE', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: ORDER }))
    const res = await merchant()
    expect(res.status).toBe(201)
    expect(mockIngestClaim.mock.calls[0][0].shipment).toMatchObject({
      provider: 'YALIDINE', externalParcelId: 'yal-ORIG01', verificationStatus: 'VERIFIED', matchedProductSku: null,
    })
  })

  it('sans téléphone → 422 avec un message clair, rien n’est créé, Yalidine non appelé', async () => {
    const res = await merchant({ customer_phone: '' })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'Le numéro de téléphone est obligatoire pour cette demande. Indiquez celui utilisé pour la commande.',
      code:  'CUSTOMER_PHONE_REQUIRED',
    })
    expect(mockIngestClaim).not.toHaveBeenCalled()
    expect(yal.state.requests).toHaveLength(0)
  })

  it('sans téléphone : refus AVANT les limites de tentatives (aucune consommée)', async () => {
    const res = await merchant({ customer_phone: '05 55' })
    expect(res.status).toBe(422)
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
    expect(mockIntegrations).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ vendorId: 'v_1', isActive: true }),
    }))
  })

  it('téléphone présent : la règle ne lit pas la base, les limites s’appliquent', async () => {
    yal.state.parcels.push(yalParcel({ order_id: ORDER }))
    await merchant()
    expect(mockIntegrations).not.toHaveBeenCalled()
    expect(mockCheckRateLimit).toHaveBeenCalled()
  })

  it('colis retourné → 422 PARCEL_RETURNED', async () => {
    yal.state.parcels.push(yalParcel({ order_id: ORDER, last_status: 'Retourné au vendeur' }))
    const res = await merchant()
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'PARCEL_RETURNED' })
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('Yalidine injoignable → 201, UNVERIFIED', async () => {
    yal.networkError()
    const res = await merchant()
    expect(res.status).toBe(201)
    expect(mockIngestClaim.mock.calls[0][0].shipment).toMatchObject({ provider: 'YALIDINE', verificationStatus: 'UNVERIFIED' })
  })
})
