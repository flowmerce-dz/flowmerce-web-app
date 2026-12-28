// POST /api/v1/returns avec une session ouverte par le portail de retour sans
// compte (`/r/<slug>`) : aucune clé API, marchand lié directement
// (`merchantId`), colis retrouvé par le client (n° de suivi, transporteur,
// téléphone non vérifié).
//
// Chaîne réelle : route → résolution de la session → submitReturn →
// vérification du colis → client Yalidine/Guepex → faux serveur. Simulés : la
// base, la lecture des identifiants, les limites, l'ingestion et le ML.
//
// Le canal par clé API est vérifié inchangé à côté.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from '../lib/delivery/fake-yalidine'

const h = vi.hoisted(() => ({
  findSession:    vi.fn(),
  updateSession:  vi.fn(),
  createSession:  vi.fn(),
  integrations:   vi.fn(),
  validateApiKey: vi.fn(),
  rateLimit:      vi.fn(),
  ingest:         vi.fn(),
  creds:          vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    returnSession:       { findUnique: h.findSession, update: h.updateSession, create: h.createSession },
    deliveryIntegration: { findMany: h.integrations },
    apiKey:              { update: vi.fn().mockResolvedValue({}) },
  },
}))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.test' } }))
vi.mock('@/lib/api-key-auth', () => ({ validateApiKey: h.validateApiKey }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.rateLimit }))
vi.mock('@/lib/services/claim-ingestion', () => ({ ingestClaim: h.ingest }))
vi.mock('@/lib/services/ml', () => ({ buildMLPayload: (i: Record<string, unknown>) => i }))
vi.mock('@/lib/telegram/links', () => ({ createClaimLinkUrl: vi.fn().mockResolvedValue(null) }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: h.creds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: vi.fn() }))

const vendor = {
  id: 'v_1', companyName: 'Caba Store', website: null, status: 'APPROVED',
  rejectionReason: null, vendorCategories: [], returnPolicy: null,
}
const YAL = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }

/** Session telle que lib/services/public-return la crée. */
function portalSession(over: Record<string, unknown> = {}) {
  return {
    id: 'rs_1', token: 'ret_portal', vendorId: null, vendor: null,
    merchantId: 'v_1', merchant: vendor,
    orderId: 'CMD-42', customerId: null, customerEmail: 'ahmed@exemple.com', customerName: '',
    customerPhone: '0770 00 00 00', customerWilaya: null, customerAge: null, customerGender: null,
    paymentMethod: null, shippingMethod: null, shippingCost: null, orderDate: '', productSku: null,
    shopName: 'Caba Store', productName: 'Robe longue', productPrice: null, productQuantity: null,
    orderTotal: null, expiresAt: new Date(Date.now() + 3_600_000), usedAt: null, createdAt: new Date(),
    trackingNumber: 'yal-ORIG01', deliveryProvider: 'YALIDINE', customerPhoneVerified: false,
    ...over,
  }
}

/** Session historique, créée par POST /api/return-sessions avec une clé API. */
function apiKeySession() {
  return portalSession({
    token: 'ret_api', vendorId: 'k_1', vendor: { id: 'k_1', vendorId: 'v_1', isActive: true, partnerAppId: null, partnerApp: null, vendor },
    merchantId: null, merchant: null, customerName: 'Ahmed Benali', customerPhone: '0555123456',
    trackingNumber: null, deliveryProvider: null, customerPhoneVerified: null,
  })
}

const ANSWERS = { customer_name: 'Ahmed Benali', reason: 'Produit défectueux', desired_resolution: 'EXCHANGE' }

let yal: ReturnType<typeof createFakeYalidine>

beforeEach(() => {
  vi.clearAllMocks()
  yal = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(yal.fetch))
  h.rateLimit.mockResolvedValue(true)
  h.updateSession.mockResolvedValue({})
  h.integrations.mockResolvedValue([{ provider: 'YALIDINE' }])
  h.creds.mockImplementation(async (_v: string, p: string) =>
    p === 'YALIDINE' || p === 'GUEPEX' ? { ok: true, credentials: YAL } : { ok: false, reason: 'not_connected' })
  h.ingest.mockResolvedValue({
    ok: true,
    claim: { id: 'claim_1', status: 'PENDING', type: 'EXCHANGE', createdAt: new Date(), aiDecision: null, fraudScore: 0, autoApproved: false, autoRejected: false, policyRejected: false },
    customerPastReturns: 0,
  })
})
afterEach(() => vi.unstubAllGlobals())

async function submit(token: string, answers: Record<string, unknown> = ANSWERS) {
  const { POST } = await import('@/app/api/v1/returns/route')
  return POST(new NextRequest('http://localhost:3000/api/v1/returns', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'x-return-token': token },
    body:    JSON.stringify({ data_consent: true, answers }),
  }))
}

describe('session du portail sans compte', () => {
  it('session sans clé API : réclamation créée, liée au marchand, « téléphone non vérifié » transmis', async () => {
    h.findSession.mockResolvedValue(portalSession())
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42', product_list: 'Robe longue' }))

    const res = await submit('ret_portal')
    expect(res.status).toBe(201)
    expect(h.validateApiKey).not.toHaveBeenCalled()

    const input = h.ingest.mock.calls[0][0]
    expect(input).toMatchObject({
      vendor:                { id: 'v_1', companyName: 'Caba Store' },
      apiKeyId:              undefined,
      orderId:               'CMD-42',
      customerName:          'Ahmed Benali',
      customerEmail:         'ahmed@exemple.com',
      productName:           'Robe longue',
      source:                'HOSTED_PAGE',
      customerPhoneVerified: false,
    })
    expect(input.shipment).toMatchObject({ provider: 'YALIDINE', verificationStatus: 'VERIFIED' })
    // Jeton à usage unique, comme pour toute session.
    expect(h.updateSession).toHaveBeenCalledWith({ where: { token: 'ret_portal' }, data: { usedAt: expect.any(Date) } })
  })

  it('le colis est revérifié chez le transporteur qui l’a trouvé (Guepex), pas le premier du catalogue', async () => {
    h.findSession.mockResolvedValue(portalSession({ deliveryProvider: 'GUEPEX' }))
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42' }))
    const res = await submit('ret_portal')
    expect(res.status).toBe(201)
    expect(yal.state.requests[0].url.hostname).toBe('api.guepex.app')
    expect(h.ingest.mock.calls[0][0].shipment).toMatchObject({ provider: 'GUEPEX' })
  })

  it('n° de suivi de la session transmis à la vérification, jamais celui du body', async () => {
    h.findSession.mockResolvedValue(portalSession({ trackingNumber: 'yal-ORIG01' }))
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42' }))
    await submit('ret_portal', { ...ANSWERS, tracking_number: 'yal-AUTRE' })
    const body = JSON.stringify(yal.state.requests.map((r) => r.url.toString()))
    expect(body).not.toContain('yal-AUTRE')
  })

  it('marchand bloqué → 403, rien n’est créé', async () => {
    h.findSession.mockResolvedValue(portalSession({ merchant: { ...vendor, status: 'REJECTED' } }))
    const res = await submit('ret_portal')
    expect(res.status).toBe(403)
    expect(h.ingest).not.toHaveBeenCalled()
  })

  it('protection contre les doublons inchangée : 409 si la réclamation existe déjà', async () => {
    h.findSession.mockResolvedValue(portalSession())
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42' }))
    h.ingest.mockResolvedValueOnce({ ok: false, scope: 'order' })
    const res = await submit('ret_portal')
    expect(res.status).toBe(409)
    expect(h.updateSession).not.toHaveBeenCalled()
  })
})

describe('plateforme partenaire suspendue', () => {
  const partnerSession = (status: string) => ({
    ...apiKeySession(),
    vendor: { id: 'k_1', vendorId: 'v_1', isActive: true, partnerAppId: 'app-1', partnerApp: { status }, vendor },
  })

  it('lien créé par la plateforme → 403, rien n’est créé, lien non consommé', async () => {
    h.findSession.mockResolvedValue(partnerSession('SUSPENDED'))
    expect((await submit('ret_api')).status).toBe(403)
    expect(h.ingest).not.toHaveBeenCalled()
    expect(h.updateSession).not.toHaveBeenCalled()
  })

  it('plateforme APPROVED → 201', async () => {
    h.findSession.mockResolvedValue(partnerSession('APPROVED'))
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42' }))
    expect((await submit('ret_api')).status).toBe(201)
  })

  it('session du portail (sans clé API) du même marchand : non affectée', async () => {
    h.findSession.mockResolvedValue(portalSession())
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42' }))
    expect((await submit('ret_portal')).status).toBe(201)
  })
})

describe('canal par clé API inchangé', () => {
  it('session par clé API : apiKeyId transmis, aucune mention de téléphone, n° de suivi non lu', async () => {
    h.findSession.mockResolvedValue(apiKeySession())
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42' }))
    const res = await submit('ret_api', { ...ANSWERS, tracking_number: 'yal-AUTRE' })
    expect(res.status).toBe(201)
    const input = h.ingest.mock.calls[0][0]
    expect(input).toMatchObject({ apiKeyId: 'k_1', customerPhoneVerified: null, source: 'HOSTED_PAGE' })
    // Vérification par n° de commande, comme avant.
    expect(yal.state.requests[0].url.searchParams.get('order_id')).toBe('CMD-42')
  })

  it('clé API désactivée → 403 avec le message d’origine', async () => {
    h.findSession.mockResolvedValue(portalSession({
      vendorId: 'k_1', vendor: { id: 'k_1', vendorId: 'v_1', isActive: false, vendor }, merchantId: null, merchant: null,
    }))
    const res = await submit('ret_api')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Clé API invalide ou compte non approuvé.' })
  })

  it('POST /api/return-sessions : session liée à la clé API, sans lien marchand direct', async () => {
    h.validateApiKey.mockResolvedValue({ ok: true, keyRecord: { id: 'k_1', key: 'hash', vendorId: 'v_1', vendor } })
    h.createSession.mockResolvedValue({ id: 'rs_9' })
    const { POST } = await import('@/app/api/return-sessions/route')
    const res = await POST(new NextRequest('http://localhost:3000/api/return-sessions', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', authorization: 'Bearer flk_test' },
      body:    JSON.stringify({ order_id: 'CMD-1', customer_email: 'a@b.dz', customer_name: 'Ahmed', product_name: 'Sac' }),
    }))
    expect(res.status).toBe(201)
    const data = h.createSession.mock.calls[0][0].data
    expect(data.vendorId).toBe('k_1')
    expect(data).not.toHaveProperty('merchantId')
    expect(data).not.toHaveProperty('customerPhoneVerified')
  })
})
