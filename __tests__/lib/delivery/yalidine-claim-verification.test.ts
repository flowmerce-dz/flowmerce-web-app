// Vérification d'une réclamation pour un marchand connecté à Yalidine :
// claim-verification.ts → adaptateur Yalidine → client, Yalidine simulé
// derrière `fetch` (aucun appel réseau).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from './fake-yalidine'

const { mockCreds, mockMarkUnverified, mockLog } = vi.hoisted(() => ({
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockLog:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: mockMarkUnverified }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))

import { verifyClaimShipment, SHIPMENT_BLOCK_MESSAGES } from '@/lib/delivery/claim-verification'

const ORDER = 'CMD-2026-0042'
const CREDS = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
let yal: ReturnType<typeof createFakeYalidine>

/** Marchand connecté à Yalidine seulement (ZR : not_connected). */
const connectYalidine = (result: unknown = { ok: true, credentials: CREDS }) =>
  mockCreds.mockImplementation(async (_v: string, provider: string) =>
    provider === 'YALIDINE' ? result : { ok: false, reason: 'not_connected' })

const input = (o: Partial<Parameters<typeof verifyClaimShipment>[0]> = {}) => ({
  vendorId:      'vendor-1',
  orderId:       ORDER,
  customerPhone: '0555 12 34 56',
  productSku:    null,
  productName:   'Nike Air Max',
  ...o,
})

const delivered = (o: Record<string, unknown> = {}) => {
  const p = yalParcel({ tracking: 'yal-ORIG01', order_id: ORDER, last_status: 'Livré', date_last_status: '2026-12-05 18:00:00', ...o })
  yal.state.parcels.push(p)
  yal.state.histories['yal-ORIG01'] = [
    { status: 'Sorti en livraison', date_status: '2026-12-03 08:10:00', reason: null },
    { status: 'Livré',              date_status: '2026-12-03 14:30:00', reason: null },
  ]
  return p
}

const paths = () => yal.state.requests.map((r) => r.url.pathname)

beforeEach(() => {
  vi.clearAllMocks()
  yal = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(yal.fetch))
  connectYalidine()
  mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Yalidine — colis trouvé', () => {
  it('livré → VERIFIED ; date de livraison = date du statut « Livré » dans /histories', async () => {
    delivered()
    const res = await verifyClaimShipment(input())
    expect(res).toEqual({
      outcome: 'recorded',
      shipment: {
        provider:           'YALIDINE',
        externalParcelId:   'yal-ORIG01',
        trackingNumber:     'yal-ORIG01',
        externalOrderId:    ORDER,
        matchedProductSku:  null,
        matchedProductName: 'Nike Air Max 42',
        deliveredAt:        new Date('2026-12-03T13:30:00Z'),
        verificationStatus: 'VERIFIED',
        flags:              [],
        verifiedAt:         expect.any(Date),
      },
    })
    expect(paths()).toEqual(['/v1/parcels', '/v1/histories/yal-ORIG01'])
    expect(yal.state.requests[0].url.searchParams.get('order_id')).toBe(ORDER)
  })

  it('SKU envoyé par la boutique : ignoré (Yalidine n’en a pas), produit rapproché, aucun signalement', async () => {
    delivered()
    const res = await verifyClaimShipment(input({ productSku: 'NK-AM-42', productName: 'Autre libellé' }))
    expect(res).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', matchedProductSku: null, matchedProductName: 'Nike Air Max 42', flags: [] } })
  })

  it('téléphone différent : pas de PHONE_MISMATCH (masqué chez Yalidine, jamais comparé)', async () => {
    delivered()
    const res = await verifyClaimShipment(input({ customerPhone: '0777 99 88 77' }))
    expect(res).toMatchObject({ shipment: { flags: [] } })
  })

  it('« Livré » absent de l’historique : repli sur date_last_status', async () => {
    delivered()
    yal.state.histories['yal-ORIG01'] = []
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { deliveredAt: new Date('2026-12-05T17:00:00Z') } })
  })
})

describe('Yalidine — colis introuvable ou ambigu → PARCEL_NOT_FOUND, réclamation créée', () => {
  it('aucun colis', async () => {
    expect(await verifyClaimShipment(input())).toMatchObject({
      outcome: 'recorded', shipment: { provider: 'YALIDINE', verificationStatus: 'PARCEL_NOT_FOUND', externalParcelId: null },
    })
  })

  it('seul un colis annexe d’échange (is_exchange) existe', async () => {
    yal.state.parcels.push(yalParcel({ order_id: ORDER, is_exchange: true }))
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
  })

  it('colis annexe ignoré : le colis normal est retenu', async () => {
    delivered()
    yal.state.parcels.push(yalParcel({ order_id: ORDER, is_exchange: 1, tracking: 'yal-ANNEXE' }))
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', externalParcelId: 'yal-ORIG01' } })
  })

  it('plusieurs envois normaux : historique non demandé', async () => {
    yal.state.parcels.push(yalParcel({ order_id: ORDER }), yalParcel({ order_id: ORDER }))
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
    expect(paths()).toEqual(['/v1/parcels'])
  })
})

describe('Yalidine — refus, aucune réclamation créée', () => {
  it.each([
    'Echèc livraison', 'Retour vers centre', 'Retourné au centre', 'Retour transfert', 'Retour groupé',
    'Retour à retirer', 'Retour vers vendeur', 'Retourné au vendeur', 'Retour non retiré',
  ])('statut « %s » → PARCEL_RETURNED', async (status) => {
    delivered({ last_status: status })
    expect(await verifyClaimShipment(input())).toEqual({
      outcome: 'blocked', code: 'PARCEL_RETURNED', message: SHIPMENT_BLOCK_MESSAGES.PARCEL_RETURNED,
    })
  })

  it.each(['En préparation', 'Sorti en livraison', 'En attente du client', 'Annulé'])('statut « %s » → PARCEL_NOT_DELIVERED', async (status) => {
    delivered({ last_status: status })
    expect(await verifyClaimShipment(input())).toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
    expect(paths()).toEqual(['/v1/parcels'])
  })
})

describe('Yalidine injoignable, lent ou saturé → UNVERIFIED, réclamation créée', () => {
  it('erreur réseau', async () => {
    delivered()
    yal.networkError()
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null } })
    expect(mockLog.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ provider: 'YALIDINE', reason: 'unreachable' }))
  })

  it('5xx', async () => {
    delivered()
    yal.respond({ status: 502 })
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('429 deux fois (une seule nouvelle tentative) → rate_limited', async () => {
    delivered()
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(mockLog.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ reason: 'rate_limited' }))
    expect(yal.state.requests).toHaveLength(2)
  })

  it('429 puis succès après Retry-After → VERIFIED', async () => {
    delivered()
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'VERIFIED' } })
  })

  it('délai dépassé → timeout', async () => {
    delivered()
    yal.hang()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('délai', 'TimeoutError')))
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(mockLog.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ reason: 'timeout' }))
  })

  it('erreur sur l’historique : colis identifié gardé, dates non', async () => {
    delivered()
    yal.respond({ status: 200, body: { has_more: false, data: [yal.state.parcels[0]], links: {} } })
    yal.respond({ status: 503 })
    expect(await verifyClaimShipment(input())).toMatchObject({
      shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: 'yal-ORIG01', trackingNumber: 'yal-ORIG01', deliveredAt: null },
    })
  })

  it('identifiants refusés → UNVERIFIED et intégration à reconnecter', async () => {
    delivered()
    connectYalidine({ ok: true, credentials: { ...CREDS, apiToken: 'révoqué' } })
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(mockMarkUnverified).toHaveBeenCalledWith('vendor-1', 'YALIDINE')
  })

  it('identifiants illisibles → UNVERIFIED, Yalidine non appelé', async () => {
    connectYalidine({ ok: false, reason: 'unreadable' })
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(yal.state.requests).toHaveLength(0)
  })
})

describe('téléphone obligatoire pour un marchand connecté à Yalidine', () => {
  it.each([
    ['absent', null],
    ['vide', '   '],
    ['trop court', '0555'],
  ])('téléphone %s → refus clair, Yalidine non appelé', async (_label, customerPhone) => {
    delivered()
    expect(await verifyClaimShipment(input({ customerPhone }))).toEqual({
      outcome: 'blocked',
      code:    'CUSTOMER_PHONE_REQUIRED',
      message: 'Le numéro de téléphone est obligatoire pour cette demande. Indiquez celui utilisé pour la commande.',
    })
    expect(yal.state.requests).toHaveLength(0)
  })

  it('exigé même si les identifiants sont illisibles', async () => {
    connectYalidine({ ok: false, reason: 'unreadable' })
    expect(await verifyClaimShipment(input({ customerPhone: null }))).toMatchObject({ outcome: 'blocked', code: 'CUSTOMER_PHONE_REQUIRED' })
  })

  it('marchand connecté à ZR seulement : téléphone toujours facultatif', async () => {
    mockCreds.mockImplementation(async (_v: string, provider: string) =>
      provider === 'ZR_EXPRESS' ? { ok: false, reason: 'unreadable' } : { ok: false, reason: 'not_connected' })
    expect(await verifyClaimShipment(input({ customerPhone: null }))).toMatchObject({ outcome: 'recorded', shipment: { provider: 'ZR_EXPRESS' } })
  })

  it('marchand sans transporteur : rien ne change', async () => {
    mockCreds.mockResolvedValue({ ok: false, reason: 'not_connected' })
    expect(await verifyClaimShipment(input({ customerPhone: null }))).toEqual({ outcome: 'skipped' })
  })
})
