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
import { normalizeAlgerianPhone, yalidineErrorMessage } from '@/lib/delivery/yalidine/operations'
import { YalidineError } from '@/lib/delivery/yalidine/client'
import { OperationInputError } from '@/lib/delivery/errors'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { availableActions, createOperation, prepareOperation } from '@/lib/delivery/operations'
import type { OperationInput } from '@/lib/delivery/types'

const CREDS = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
const RECIPIENT = { firstName: 'Ahmed', lastName: 'Benali', phone: '+213 555 12 34 56', address: '12 rue des Oliviers' }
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

describe('opérations', () => {
  const opInput = (o: Partial<OperationInput> = {}): OperationInput => ({
    externalParcelId: 'yal-AAA111', matchedProductSku: null, claimId: 'clm_000000000000000000abc',
    amount: 0, quantity: 1, productId: null, catalogProduct: null, flowmercePrice: 8900,
    feePayer: 'VENDOR', recipient: RECIPIENT, ...o,
  })

  beforeEach(() => { yal.state.parcels.push(yalParcel({ tracking: 'yal-AAA111' })) })

  it('previewOperation : destinataire demandé, produit du colis présélectionné', async () => {
    expect(await yalidineAdapter.previewOperation(CREDS, 'EXCHANGE', { externalParcelId: 'yal-AAA111', matchedProductSku: null })).toEqual({
      products: [{ productId: 'yal-AAA111', name: 'Nike Air Max 42', sku: null }],
      preselectedProductId: 'yal-AAA111',
      estimatedFees: null,
      recipientRequired: true,
    })
  })

  it('échange : destinataire saisi (jamais les valeurs masquées), has_exchange, produit à reprendre', async () => {
    const body = await yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())
    expect(body).toEqual({
      order_id: 'CMD-1-ECH', from_wilaya_name: 'Alger',
      firstname: 'Ahmed', familyname: 'Benali', contact_phone: '0555123456', address: '12 rue des Oliviers',
      to_wilaya_name: 'Oran', to_commune_name: 'Oran', product_list: 'Nike Air Max 42',
      price: 0, do_insurance: false, declared_value: 8900, length: 30, width: 20, height: 12, weight: 2,
      freeshipping: true, is_stopdesk: false, has_exchange: true, product_to_collect: 'Nike Air Max 42',
    })
    expect(JSON.stringify(body)).not.toContain('****')
  })

  it('renvoi en point relais : stopdesk repris, pas d’échange, frais à la charge du client', async () => {
    Object.assign(yal.state.parcels[0], { is_stopdesk: 1, stopdesk_id: 31001 })
    const body = await yalidineAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput({ feePayer: 'CUSTOMER', amount: 500 }))
    expect(body).toMatchObject({ order_id: 'CMD-1-REN', is_stopdesk: true, stopdesk_id: 31001, has_exchange: false, freeshipping: false, price: 500 })
    expect(body).not.toHaveProperty('product_to_collect')
  })

  it('noms absents du colis : traduits via /wilayas et /communes', async () => {
    Object.assign(yal.state.parcels[0], { from_wilaya_name: null, to_wilaya_name: null, to_commune_name: null, to_commune_id: 3102 })
    const body = await yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())
    expect(body).toMatchObject({ from_wilaya_name: 'Alger', to_wilaya_name: 'Oran', to_commune_name: 'Bir El Djir' })
  })

  it('destinataire incomplet, téléphone invalide, opération non prise en charge → OperationInputError, aucun appel de création', async () => {
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ recipient: null }))).rejects.toBeInstanceOf(OperationInputError)
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ recipient: { ...RECIPIENT, address: '' } }))).rejects.toBeInstanceOf(OperationInputError)
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ recipient: { ...RECIPIENT, phone: '12' } }))).rejects.toThrow('Téléphone du destinataire invalide.')
    await expect(yalidineAdapter.buildOperation(CREDS, 'REFUND', opInput())).rejects.toBeInstanceOf(OperationInputError)
    expect(yal.state.created).toHaveLength(0)
  })

  it('dimensions inconnues → OperationInputError', async () => {
    yal.state.parcels[0].weight = null
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())).rejects.toThrow('Dimensions ou poids')
  })

  it('createOperation : un seul colis, rôle NEW', async () => {
    const body = await yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())
    expect(await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', body)).toEqual({
      parcels: [{ role: 'NEW', externalParcelId: 'yal-NEW1', trackingNumber: 'yal-NEW1' }],
      deliveryPrice: null,
      returnPrice: null,
    })
  })

  it('fetchParcelStatus : statut brut, retour déduit, date', async () => {
    yal.state.parcels[0].last_status = 'Retour vers vendeur'
    expect(await yalidineAdapter.fetchParcelStatus!(CREDS, 'yal-AAA111')).toEqual({
      rawStatus: 'Retour vers vendeur', isReturn: true, updatedAt: new Date('2026-12-01T09:00:00Z'),
    })
  })

  it('normalizeAlgerianPhone', () => {
    expect(normalizeAlgerianPhone('+213 555 12 34 56')).toBe('0555123456')
    expect(normalizeAlgerianPhone('00213555123456')).toBe('0555123456')
    expect(normalizeAlgerianPhone('021 23 45 67')).toBe('021234567')
    expect(normalizeAlgerianPhone('0855123456')).toBeNull()
  })

  it('messages d’erreur', () => {
    expect(yalidineErrorMessage(new YalidineError('unauthorized', 401), 'read')).toContain('Reconnectez Yalidine')
    expect(yalidineErrorMessage(new YalidineError('timeout'), 'create')).toContain('a peut-être été créé')
    expect(yalidineErrorMessage(new YalidineError('unexpected', 200, 'commune introuvable'), 'create')).toBe('Yalidine a refusé la demande : commune introuvable')
    expect(yalidineErrorMessage(new OperationInputError('x'), 'read')).toBe('x')
    expect(yalidineErrorMessage(new Error('boom'), 'read')).toBe('Une erreur est survenue. Réessayez.')
  })
})

describe('opérations de bout en bout (operations.ts)', () => {
  const VENDOR = 'vendorY'
  const CLAIM  = 'clm_000000000000000000yal'

  function seed(aiDecision = 'Exchange') {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-AAA111' }))
    h.db.t.integrations.push({ id: 'intY', vendorId: VENDOR, provider: 'YALIDINE', isActive: true })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Ben Ali', customerPhone: '0555123456',
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'YALIDINE', externalParcelId: 'yal-AAA111', matchedProductSku: null },
    })
  }

  it('remboursement et récupération seule jamais proposés', () => {
    const claim = (aiDecision: string) => ({ status: 'APPROVED', aiDecision, shipment: { provider: 'YALIDINE', externalParcelId: 'yal-1' }, deliveryOperations: [] })
    expect(availableActions(claim('Exchange'), true)).toEqual(['EXCHANGE'])
    expect(availableActions(claim('Refund'), true)).toEqual([])
    expect(availableActions(claim('Repair'), true)).toEqual([])
  })

  it('fenêtre de confirmation : destinataire prérempli depuis la réclamation', async () => {
    seed()
    const res = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(res).toMatchObject({
      ok: true,
      draft: { recipient: { firstName: 'Ahmed', lastName: 'Ben Ali', phone: '0555123456', address: '' }, estimatedFees: null },
    })
  })

  it('création : colis Yalidine enregistré, une seule fois', async () => {
    seed()
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', recipient: RECIPIENT })
    expect(res).toMatchObject({ ok: true })
    expect(h.db.t.operations[0]).toMatchObject({ provider: 'YALIDINE', type: 'EXCHANGE', requestStatus: 'CREATED' })
    expect(h.db.t.parcels).toMatchObject([{ role: 'NEW', externalParcelId: 'yal-NEW1', trackingNumber: 'yal-NEW1' }])
    expect(yal.state.created).toHaveLength(1)
  })

  it('destinataire manquant : refus avant toute écriture', async () => {
    seed()
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(res).toMatchObject({ ok: false, code: 'invalid' })
    expect(h.db.t.operations).toHaveLength(0)
    expect(yal.state.created).toHaveLength(0)
  })

  it('destinataire avec du HTML : refusé', async () => {
    seed()
    const res = await createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
      recipient: { ...RECIPIENT, address: '<script>' },
    })
    expect(res).toEqual({ ok: false, code: 'invalid', error: 'Destinataire invalide.' })
  })
})
