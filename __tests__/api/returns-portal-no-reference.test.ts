// Portail de retour sans compte, colis SANS n° de commande chez le
// transporteur (créé à la main, sans `externalId` ZR par exemple).
//
// Chaîne réelle, du n° de suivi à la réclamation : lookupPortalParcel →
// startPortalReturn → POST /api/v1/returns avec la session créée →
// vérification du colis → clients HTTP → faux serveurs des transporteurs.
// Simulés : la base, la lecture des identifiants, les limites, l'ingestion et
// le ML.
//
// Le canal par clé API est vérifié inchangé à côté : son n° de suivi n'est pas
// fiable et ne désigne jamais le colis à lui seul.

import { randomBytes } from 'node:crypto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeZr, parcel as zrParcel, FAKE_SECRET, FAKE_TENANT } from '../lib/delivery/fake-zr'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from '../lib/delivery/fake-yalidine'
import { createFakeZimou, zimouPackage, FAKE_ZIMOU_TOKEN } from '../lib/delivery/fake-zimou'
import { createFakeEcotrack, ecotrackOrder, FAKE_ECOTRACK_TOKEN } from '../lib/delivery/fake-ecotrack'
import { createFakeNoest, noestOrder, FAKE_NOEST_GUID, FAKE_NOEST_TOKEN } from '../lib/delivery/fake-noest'

const h = vi.hoisted(() => ({
  provider:       '',
  session:        null as Record<string, unknown> | null,
  validateApiKey: vi.fn(),
  ingest:         vi.fn(),
  env:            { INTEGRATION_ENCRYPTION_KEY: '', NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.test' },
}))

const vendor = {
  id: 'v_1', companyName: 'Caba Store', website: null, status: 'APPROVED',
  rejectionReason: null, vendorCategories: [], returnPolicy: null,
}

vi.mock('@/lib/env', () => ({ env: h.env }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    vendor:              { findUnique: vi.fn(async () => ({ id: 'v_1', companyName: 'Caba Store', status: 'APPROVED' })) },
    deliveryIntegration: { findMany: vi.fn(async () => [{ provider: h.provider }]) },
    apiKey:              { update: vi.fn().mockResolvedValue({}) },
    returnSession: {
      create:     vi.fn(async ({ data }: { data: Record<string, unknown> }) => { h.session = data; return { id: 'rs_1' } }),
      findUnique: vi.fn(async () => h.session),
      update:     vi.fn().mockResolvedValue({}),
    },
  },
}))
vi.mock('@/lib/api-key-auth', () => ({ validateApiKey: h.validateApiKey }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn().mockResolvedValue(true) }))
vi.mock('@/lib/services/claim-ingestion', () => ({ ingestClaim: h.ingest }))
vi.mock('@/lib/services/ml', () => ({ buildMLPayload: (i: Record<string, unknown>) => i }))
vi.mock('@/lib/telegram/links', () => ({ createClaimLinkUrl: vi.fn().mockResolvedValue(null) }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: vi.fn() }))

const CREDS: Record<string, unknown> = {
  ZR_EXPRESS: { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT },
  YALIDINE:   { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN },
  GUEPEX:     { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN },
  ZIMOU:      { apiToken: FAKE_ZIMOU_TOKEN },
  ECOTRACK:   { company: 'anderson', apiToken: FAKE_ECOTRACK_TOKEN, selfValidate: false },
  NOEST:      { apiToken: FAKE_NOEST_TOKEN, userGuid: FAKE_NOEST_GUID, selfValidate: false },
}
vi.mock('@/lib/delivery/credentials', () => ({
  getActiveDeliveryCredentials: vi.fn(async (_v: string, p: string) =>
    p === h.provider ? { ok: true, credentials: CREDS[p] } : { ok: false, reason: 'not_connected' }),
}))

import { lookupPortalParcel, startPortalReturn } from '@/lib/services/public-return'
import { resetEcotrackLimiter } from '@/lib/delivery/ecotrack/rate-limit'
import { resetNoestLimiter } from '@/lib/delivery/noest/client'
import { POST } from '@/app/api/v1/returns/route'

const PHONE = '0555123456'

let zr:    ReturnType<typeof createFakeZr>
let yal:   ReturnType<typeof createFakeYalidine>
let zimou: ReturnType<typeof createFakeZimou>
let eco:   ReturnType<typeof createFakeEcotrack>
let noest: ReturnType<typeof createFakeNoest>

function routedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const { hostname } = new URL(String(input))
  if (hostname === 'api.zrexpress.app') return zr.fetch(String(input), init)
  if (hostname === 'api.yalidine.app' || hostname === 'api.guepex.app') return yal.fetch(input, init)
  if (hostname === 'zimou.express') return zimou.fetch(input, init)
  if (hostname.endsWith('ecotrack.dz')) return eco.fetch(input, init)
  return noest.fetch(String(input), init)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  h.session = null
  resetEcotrackLimiter()
  resetNoestLimiter()
  zr    = createFakeZr()
  yal   = createFakeYalidine()
  zimou = createFakeZimou()
  eco   = createFakeEcotrack({ 'anderson-ecommerce.ecotrack.dz': FAKE_ECOTRACK_TOKEN })
  noest = createFakeNoest()
  vi.stubGlobal('fetch', vi.fn(routedFetch))
  h.ingest.mockResolvedValue({
    ok: true,
    claim: { id: 'claim_1', status: 'PENDING', type: 'EXCHANGE', createdAt: new Date(), aiDecision: null, fraudScore: 0, autoApproved: false, autoRejected: false, policyRejected: false },
    customerPastReturns: 0,
  })
})
afterEach(() => vi.unstubAllGlobals())

/** Étapes 1 et 2 du portail : la session telle que le service l'enregistre. */
async function openPortalSession(trackingNumber: string) {
  const found = await lookupPortalParcel({
    slug: 'caba-store', trackingNumber, phone: PHONE, email: 'ahmed@exemple.com', ip: '1.2.3.4',
  })
  if (!found.ok) throw new Error(`colis non retrouvé : ${found.code}`)
  const started = await startPortalReturn({ slug: 'caba-store', selection: found.selection, productIndex: 0, ip: '1.2.3.4' })
  if (!started.ok) throw new Error(`session refusée : ${started.code}`)
  // Relations lues avec la session à la soumission.
  h.session = {
    id: 'rs_1', vendorId: null, vendor: null, merchant: vendor, usedAt: null, createdAt: new Date(),
    customerId: null, customerWilaya: null, customerAge: null, customerGender: null, paymentMethod: null,
    shippingMethod: null, shippingCost: null, orderDate: '', productSku: null, productPrice: null,
    productQuantity: null, orderTotal: null, ...h.session,
  }
  return started.token
}

async function submit(headers: Record<string, string>, answers: Record<string, unknown>, root: Record<string, unknown> = {}) {
  return POST(new NextRequest('http://localhost:3000/api/v1/returns', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body:    JSON.stringify({ data_consent: true, answers, ...root }),
  }))
}
const submitPortal = (token: string) =>
  submit({ 'x-return-token': token }, { customer_name: 'Ahmed Benali', reason: 'Produit défectueux', desired_resolution: 'EXCHANGE' })

const recorded = () => h.ingest.mock.calls[0][0].shipment

describe('portail : colis sans n° de commande', () => {
  it.each([
    ['ZR_EXPRESS', () => {
      const p = zrParcel({ trackingNumber: 'ZR-NOREF', externalId: null as unknown as string })
      zr.parcels.push(p)
      return { id: p.id, tracking: 'ZR-NOREF' }
    }],
    ['YALIDINE', () => {
      yal.state.parcels.push(yalParcel({ tracking: 'yal-NOREF', order_id: '' }))
      return { id: 'yal-NOREF', tracking: 'yal-NOREF' }
    }],
    ['GUEPEX', () => {
      yal.state.parcels.push(yalParcel({ tracking: 'gpx-NOREF', order_id: '' }))
      return { id: 'gpx-NOREF', tracking: 'gpx-NOREF' }
    }],
    ['ZIMOU', () => {
      const p = zimouPackage({ tracking_code: 'ZIM-NOREF', order_id: '' })
      zimou.state.packages.push(p)
      return { id: String(p.id), tracking: 'ZIM-NOREF' }
    }],
    ['ECOTRACK', () => {
      eco.state.orders.push(ecotrackOrder({ tracking: 'ECQNOREF', reference: null }))
      return { id: 'ECQNOREF', tracking: 'ECQNOREF' }
    }],
  ])('%s : VERIFIED, identifiant du colis enregistré', async (provider, seed) => {
    h.provider = provider
    const { id, tracking } = seed()
    const token = await openPortalSession(tracking)
    expect(h.session).toMatchObject({ orderId: tracking, trackingNumber: tracking, deliveryProvider: provider })

    expect((await submitPortal(token)).status).toBe(201)
    expect(recorded()).toMatchObject({
      provider, externalParcelId: id, trackingNumber: tracking, verificationStatus: 'VERIFIED', flags: [],
    })
  })

  it('ZR avec externalId : VERIFIED, n° de commande gardé', async () => {
    h.provider = 'ZR_EXPRESS'
    const p = zrParcel({ trackingNumber: 'ZR-REF', externalId: 'CMD-42' })
    zr.parcels.push(p)
    expect((await submitPortal(await openPortalSession('ZR-REF'))).status).toBe(201)
    expect(recorded()).toMatchObject({
      externalParcelId: p.id, externalOrderId: 'CMD-42', trackingNumber: 'ZR-REF', verificationStatus: 'VERIFIED', flags: [],
    })
  })

  it('téléphone du colis différent à la soumission : PHONE_MISMATCH', async () => {
    h.provider = 'ZR_EXPRESS'
    const p = zrParcel({ trackingNumber: 'ZR-NOREF', externalId: null as unknown as string })
    zr.parcels.push(p)
    const token = await openPortalSession('ZR-NOREF')
    p.customer.phone.number1 = '+213661000000'
    expect((await submitPortal(token)).status).toBe(201)
    expect(recorded()).toMatchObject({ externalParcelId: p.id, verificationStatus: 'VERIFIED', flags: ['PHONE_MISMATCH'] })
  })

  it('colis passé en retour entre la recherche et la soumission : 422, rien n’est créé', async () => {
    h.provider = 'ZR_EXPRESS'
    const p = zrParcel({ trackingNumber: 'ZR-NOREF', externalId: null as unknown as string })
    zr.parcels.push(p)
    const token = await openPortalSession('ZR-NOREF')
    p.markedAsReturnAt = '2026-12-05T09:30:00.1234567'
    const res = await submitPortal(token)
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'PARCEL_RETURNED' })
    expect(h.ingest).not.toHaveBeenCalled()
  })
})

describe('portail : NOEST inchangé', () => {
  it('livré puis retourné après la recherche : UNVERIFIED, colis gardé, réclamation créée', async () => {
    h.provider = 'NOEST'
    const o = noestOrder({ tracking: 'NSTRET', reference: 'CMD-42' }, [{ event_key: 'livred', date: '2026-12-06 15:00:00' }])
    noest.state.orders.push(o)
    const token = await openPortalSession('NSTRET')
    o.activity.push({ event_key: 'return_asked_by_customer', date: '2026-12-07 10:00:00' })
    expect((await submitPortal(token)).status).toBe(201)
    expect(recorded()).toMatchObject({ externalParcelId: 'NSTRET', verificationStatus: 'UNVERIFIED', flags: [] })
  })

  it('sans référence : UNVERIFIED avec REFERENCE_MISMATCH', async () => {
    h.provider = 'NOEST'
    noest.state.orders.push(noestOrder({ tracking: 'NSTNOREF', reference: null }, [{ event_key: 'livred', date: '2026-12-06 15:00:00' }]))
    expect((await submitPortal(await openPortalSession('NSTNOREF'))).status).toBe(201)
    expect(recorded()).toMatchObject({ externalParcelId: 'NSTNOREF', verificationStatus: 'UNVERIFIED', flags: ['REFERENCE_MISMATCH'] })
  })
})

describe('API boutique : n° de suivi non fiable, comportement inchangé', () => {
  const submitShop = (extra: Record<string, unknown>) => {
    h.validateApiKey.mockResolvedValue({ ok: true, keyRecord: { id: 'k_1', key: 'hash', vendorId: 'v_1', vendor } })
    return submit({ authorization: 'Bearer flk_test' }, {
      order_id: 'CMD-1', customer_id: 'CUST-1', customer_name: 'Ahmed Benali', customer_email: 'ahmed@exemple.com',
      customer_phone: PHONE, customer_wilaya: 'Alger', product_name: 'Nike Air Max', payment_method: 'Cash on Delivery',
      shipping_method: 'Livraison à domicile', shipping_cost: 500, order_date: '2026-12-01', reason: 'Produit défectueux',
      desired_resolution: 'EXCHANGE', description: 'Panne au premier usage.', data_consent: true, ...extra,
    }, { orderId: 'CMD-1', productId: 'prod_1' })
  }

  it('ZR : le n° de suivi d’un colis livré ne désigne pas ce colis, recherche par n° de commande', async () => {
    h.provider = 'ZR_EXPRESS'
    zr.parcels.push(zrParcel({ trackingNumber: 'ZR-AUTRE', externalId: 'CMD-AUTRE' }))
    expect((await submitShop({ tracking_number: 'ZR-AUTRE' })).status).toBe(201)
    expect(recorded()).toMatchObject({ externalParcelId: null, verificationStatus: 'PARCEL_NOT_FOUND' })
    expect(zr.callsTo('search').map((c) => (c.body as { advancedFilter: { field: string } }).advancedFilter.field)).toEqual(['externalId'])
  })

  it('Ecotrack : colis d’une autre commande toujours refusé', async () => {
    h.provider = 'ECOTRACK'
    eco.state.orders.push(ecotrackOrder({ tracking: 'ECQAUTRE', reference: 'CMD-AUTRE' }))
    expect((await submitShop({ tracking_number: 'ECQAUTRE' })).status).toBe(201)
    expect(recorded()).toMatchObject({ externalParcelId: null, verificationStatus: 'PARCEL_NOT_FOUND' })
  })
})
