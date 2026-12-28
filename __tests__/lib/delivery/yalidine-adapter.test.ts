import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from './fake-yalidine'
import { createFakeDb, type FakeDb } from './fake-db'

const h = vi.hoisted(() => ({
  db:                 null as unknown as FakeDb,
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockLog:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/prisma', () => ({ get prisma() { return h.db.prisma } }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: h.mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: h.mockMarkUnverified }))
vi.mock('@/lib/logger', () => ({ log: h.mockLog }))

import { yalidineAdapter } from '@/lib/delivery/yalidine/adapter'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'

const CREDS = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
let yal: ReturnType<typeof createFakeYalidine>

beforeEach(() => {
  vi.clearAllMocks()
  h.db = createFakeDb()
  yal  = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(yal.fetch))
  // Marchand connecté à Yalidine seulement.
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'YALIDINE' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllGlobals())

describe('contrat', () => {
  it('capacités demandées ; pas de webhook déclarable', () => {
    expect(yalidineAdapter.capabilities).toEqual({
      verifyShipment: true, exchange: true, refund: false, repairPickup: false, resend: true, autoWebhook: false, polling: true,
    })
    expect(yalidineAdapter.webhook).toBeUndefined()
  })

  it('identifiants : API ID + token, token masqué à l’affichage', async () => {
    expect(yalidineAdapter.credentialsSchema.safeParse({ apiId: ' id ', apiToken: ' tok ' })).toMatchObject({ success: true, data: { apiId: 'id', apiToken: 'tok' } })
    expect(yalidineAdapter.credentialsSchema.safeParse({ apiId: '', apiToken: 'x' }).success).toBe(false)
    expect(yalidineAdapter.display(CREDS)).toEqual([
      { label: 'API ID', value: FAKE_API_ID },
      { label: 'API token', value: `••••••••${FAKE_API_TOKEN.slice(-4)}` },
    ])
    expect(await yalidineAdapter.verify(CREDS)).toEqual({ ok: true, accountName: null })
    expect(await yalidineAdapter.verify({ ...CREDS, apiToken: 'faux' })).toMatchObject({ ok: false, reason: 'invalid_key' })
  })
})

describe('findOriginalShipment', () => {
  it('colis livré : date de livraison, produit, aucun téléphone (masqués)', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-AAA111' }))
    expect(await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({
      status: 'found',
      shipment: {
        externalParcelId: 'yal-AAA111',
        trackingNumber:   'yal-AAA111',
        returned:         false,
        delivered:        true,
        deliveredAt:      new Date('2026-12-01T09:00:00Z'),
        products:         [{ productSku: null, productName: 'Nike Air Max 42' }],
        productSkus:      false,
        customerPhones:   null,
      },
    })
  })

  it('date absente : prise dans /histories', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-AAA111', date_last_status: null }))
    yal.state.histories['yal-AAA111'] = [
      { status: 'Sorti en livraison', date_status: '2026-11-30 08:00:00', reason: null },
      { status: 'Livré', date_status: '2026-11-30 15:00:00', reason: null },
    ]
    const res = await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1')
    expect(res).toMatchObject({ status: 'found', shipment: { deliveredAt: new Date('2026-11-30T14:00:00Z') } })
  })

  it('aucun colis → not_found ; deux envois → multiple ; colis d’échange ignoré', async () => {
    expect(await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'not_found' })
    yal.state.parcels.push(yalParcel({ is_exchange: true }))
    expect(await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'not_found' })
    yal.state.parcels.push(yalParcel(), yalParcel())
    expect(await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'multiple', count: 2 })
  })

  it('retourné / pas encore livré', async () => {
    yal.state.parcels.push(yalParcel({ last_status: 'Retourné au vendeur' }))
    expect(await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({ shipment: { returned: true, delivered: false } })
    yal.state.parcels[0].last_status = 'Sorti en livraison'
    expect(await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({ shipment: { returned: false, delivered: false, deliveredAt: null } })
  })

  it('identifiants refusés → error unauthorized ; colis déjà identifié gardé si l’erreur vient après', async () => {
    expect(await yalidineAdapter.findOriginalShipment({ ...CREDS, apiToken: 'faux' }, 'CMD-1'))
      .toEqual({ status: 'error', code: 'unauthorized', parcel: null })
    yal.state.parcels.push(yalParcel({ tracking: 'yal-AAA111', date_last_status: null }))
    yal.respond({ status: 200, body: { has_more: false, data: [yal.state.parcels[0]], links: {} } })
    yal.respond({ status: 503 })
    expect(await yalidineAdapter.findOriginalShipment(CREDS, 'CMD-1'))
      .toEqual({ status: 'error', code: 'unreachable', parcel: { externalParcelId: 'yal-AAA111', trackingNumber: 'yal-AAA111' } })
  })
})

describe('verifyClaimShipment — marchand connecté à Yalidine', () => {
  it('VERIFIED, provider YALIDINE, pas de comparaison de téléphone', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-AAA111' }))
    const res = await verifyClaimShipment({ vendorId: 'v1', orderId: 'CMD-1', customerPhone: '0777000000', productSku: null, productName: 'Nike Air Max 42' })
    expect(res).toMatchObject({
      outcome: 'recorded',
      shipment: {
        provider: 'YALIDINE', externalParcelId: 'yal-AAA111', verificationStatus: 'VERIFIED', flags: [],
        matchedProductName: 'Nike Air Max 42', deliveredAt: new Date('2026-12-01T09:00:00Z'),
      },
    })
  })

  it('colis pas encore livré → bloqué', async () => {
    yal.state.parcels.push(yalParcel({ last_status: 'En préparation' }))
    expect(await verifyClaimShipment({ vendorId: 'v1', orderId: 'CMD-1', customerPhone: '0555123456', productSku: null, productName: null }))
      .toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
  })
})

// Opérations (échange, renvoi, étapes manuelles) : yalidine-operations.test.ts
