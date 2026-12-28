// Vérification d'une réclamation pour un marchand connecté à Yalidine ET à
// MDM Express : claim-verification.ts → vrais adaptateurs → clients HTTP →
// faux serveurs Yalidine et MDM derrière `fetch` (aucun appel réseau, aucun
// identifiant réel).
//
// Cas d'origine du bug : Yalidine (premier du catalogue) répondait
// « introuvable » et la recherche s'arrêtait, alors que le colis était chez MDM.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from './fake-yalidine'
import { createFakeMdm, mdmParcel, FAKE_MDM_KEY, FAKE_MDM_STORE } from './fake-mdm'

const { mockCreds, mockMarkUnverified, mockLog } = vi.hoisted(() => ({
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockLog:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: mockMarkUnverified }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))

import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { resetMdmLimiter } from '@/lib/delivery/mdm/client'

const ORDER = 'CMD-2026-0077'
const PHONE = '0555 12 34 56'
const CREDS: Record<string, unknown> = {
  YALIDINE: { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN },
  MDM:      { apiKey: FAKE_MDM_KEY, storeId: FAKE_MDM_STORE },
}

let yal: ReturnType<typeof createFakeYalidine>
let mdm: ReturnType<typeof createFakeMdm>

async function routedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input))
  if (url.hostname === 'api.yalidine.app') return yal.fetch(input, init)
  if (url.hostname === 'api.mdm.express') return mdm.fetch(String(input), init)
  throw new Error(`hôte inattendu : ${url.hostname}`)
}

const input = (o: Partial<Parameters<typeof verifyClaimShipment>[0]> = {}) => ({
  vendorId:      'vendor-1',
  orderId:       ORDER,
  customerPhone: PHONE,
  productSku:    null,
  productName:   'Nike Air Max 42',
  ...o,
})

beforeEach(() => {
  vi.clearAllMocks()
  resetMdmLimiter()
  yal = createFakeYalidine()
  mdm = createFakeMdm()
  vi.stubGlobal('fetch', vi.fn(routedFetch))
  mockCreds.mockImplementation(async (_v: string, provider: string) =>
    CREDS[provider] ? { ok: true, credentials: CREDS[provider] } : { ok: false, reason: 'not_connected' })
  mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Yalidine et MDM connectés', () => {
  it('colis MDM avec n° de suivi : trouvé chez MDM, alors que Yalidine ne le connaît pas', async () => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)

    const res = await verifyClaimShipment(input({ trackingNumber: p.trackingId }))

    expect(res).toMatchObject({
      outcome:  'recorded',
      shipment: {
        provider:           'MDM',
        externalParcelId:   p.trackingId,
        trackingNumber:     p.trackingId,
        verificationStatus: 'VERIFIED',
        flags:              [],
        matchedProductName: 'Nike Air Max 42',
      },
    })
    // Les deux ont été interrogés (aucune société indiquée).
    expect(yal.state.requests.length).toBeGreaterThan(0)
    expect(mdm.state.requests.length).toBeGreaterThan(0)
  })

  it('société indiquée « MDM » et colis livré chez elle : Yalidine n’est pas appelé', async () => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    const res = await verifyClaimShipment(input({ trackingNumber: p.trackingId, carrierHint: 'MDM' }))
    expect(res).toMatchObject({ shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
    expect(yal.state.requests).toHaveLength(0)
  })

  it('société indiquée fausse (Yalidine) : colis quand même trouvé chez MDM', async () => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    const res = await verifyClaimShipment(input({ trackingNumber: p.trackingId, carrierHint: 'YALIDINE' }))
    expect(res).toMatchObject({ shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
    expect(yal.state.requests.length).toBeGreaterThan(0)
  })

  it('colis Yalidine (sans n° de suivi) : trouvé chez Yalidine ; MDM sans n° de suivi ne bloque rien', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: ORDER, last_status: 'Livré', date_last_status: '2026-12-05 18:00:00' }))
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ shipment: { provider: 'YALIDINE', externalParcelId: 'yal-ORIG01', verificationStatus: 'VERIFIED' } })
    expect(mdm.state.requests).toHaveLength(0) // MDM : `tracking_missing`, aucun appel
  })

  it('sans téléphone : refus CUSTOMER_PHONE_REQUIRED (Yalidine l’exige), aucun transporteur appelé', async () => {
    const res = await verifyClaimShipment(input({ customerPhone: null, trackingNumber: 'DLV-TEST1' }))
    expect(res).toMatchObject({ outcome: 'blocked', code: 'CUSTOMER_PHONE_REQUIRED' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('aucune donnée personnelle, clé ou n° de suivi au journal', async () => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    await verifyClaimShipment(input({ trackingNumber: p.trackingId }))
    const logged = JSON.stringify([mockLog.info.mock.calls, mockLog.warn.mock.calls, mockLog.error.mock.calls])
    for (const s of [p.trackingId, '555123456', 'Benali', FAKE_MDM_KEY, FAKE_API_TOKEN, 'Nike']) {
      expect(logged).not.toContain(s)
    }
    expect(mockLog.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({
      provider: 'MDM',
      status:   'VERIFIED',
      searched: [{ provider: 'YALIDINE', status: 'not_found' }, { provider: 'MDM', status: 'found' }],
    }))
  })
})
