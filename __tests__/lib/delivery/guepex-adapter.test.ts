// Guepex : même API que Yalidine, autre URL de base (https://api.guepex.app/v1/).
// L'adaptateur est une instance de `createYalidineFamilyAdapter` : on vérifie
// ici que chaque appel part vers api.guepex.app (et jamais vers
// api.yalidine.app), et que les textes affichés nomment Guepex. Jamais
// d'appel réseau : `fetch` est remplacé par le faux serveur Yalidine, qui
// enregistre l'URL complète de chaque requête.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN, type FakeYalParcel } from './fake-yalidine'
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
vi.mock('@/lib/env', () => ({ env: { TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))

import { guepexAdapter, GUEPEX_BASE_URL } from '@/lib/delivery/guepex/adapter'
import { yalidineAdapter } from '@/lib/delivery/yalidine/adapter'
import { YalidineError } from '@/lib/delivery/yalidine/client'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { DELIVERY_PROVIDERS, AVAILABLE_DELIVERY_PROVIDER_KEYS } from '@/lib/delivery/providers'
import { createOperation, prepareOperation } from '@/lib/delivery/operations'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'
import { shipmentStatusLabel } from '@/components/claims/ShipmentBadges'
import { customerLogisticsText } from '@/lib/services/logistics-notification'
import type { OperationInput } from '@/lib/delivery/types'

const CREDS     = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
const RECIPIENT = { firstName: 'Ahmed', lastName: 'Benali', phone: '0555123456' }
let fake: ReturnType<typeof createFakeYalidine>

const stopdeskParcel = (o: Partial<FakeYalParcel> = {}) =>
  yalParcel({ tracking: 'gpx-AAA111', is_stopdesk: 1, stopdesk_id: 31001, ...o })

const hosts = () => [...new Set(fake.state.requests.map((r) => r.url.host))]

/** Toutes les requêtes sont parties vers Guepex, aucune vers Yalidine. */
function expectOnlyGuepex() {
  expect(fake.state.requests.length).toBeGreaterThan(0)
  expect(hosts()).toEqual(['api.guepex.app'])
  for (const r of fake.state.requests) {
    expect(r.url.protocol).toBe('https:')
    expect(r.url.pathname.startsWith('/v1/')).toBe(true)
    expect(r.url.host).not.toBe('api.yalidine.app')
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.db = createFakeDb()
  fake = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(fake.fetch))
  // Marchand connecté à Guepex seulement.
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'GUEPEX' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllGlobals())

// ── Enregistrement ───────────────────────────────────────────────────────────

describe('enregistrement', () => {
  it('catalogue : « Guepex », proposé au marchand', () => {
    expect(DELIVERY_PROVIDERS.GUEPEX).toMatchObject({ label: 'Guepex', available: true })
    expect(AVAILABLE_DELIVERY_PROVIDER_KEYS).toContain('GUEPEX')
  })

  it('registre : adaptateur Guepex, même contrat que Yalidine (fabrique commune)', () => {
    expect(DELIVERY_ADAPTERS.GUEPEX).toBe(guepexAdapter)
    expect(guepexAdapter.provider).toBe('GUEPEX')
    expect(yalidineAdapter.provider).toBe('YALIDINE')
    expect(GUEPEX_BASE_URL).toBe('https://api.guepex.app/v1/')
    expect(guepexAdapter.capabilities).toEqual(yalidineAdapter.capabilities)
    expect(guepexAdapter.manualSteps).toEqual(yalidineAdapter.manualSteps)
    expect(guepexAdapter.credentialsSchema).toBe(yalidineAdapter.credentialsSchema)
    expect(guepexAdapter.parcelPhase).toBe(yalidineAdapter.parcelPhase)
    expect(guepexAdapter.requiresCustomerPhone).toBe(true)
    expect(guepexAdapter.stopdeskOnly).toBe(true)
    expect(guepexAdapter.webhook).toBeUndefined()
  })
})

// ── URL appelée ──────────────────────────────────────────────────────────────

describe('URL : api.guepex.app, jamais api.yalidine.app', () => {
  it('connexion : GET https://api.guepex.app/v1/wilayas avec X-API-ID / X-API-TOKEN', async () => {
    expect(await guepexAdapter.verify(CREDS)).toEqual({ ok: true, accountName: null })
    expect(fake.state.requests).toHaveLength(1)
    const [req] = fake.state.requests
    expect(req.method).toBe('GET')
    expect(req.url.origin + req.url.pathname).toBe('https://api.guepex.app/v1/wilayas')
    expect(req.headers.get('x-api-id')).toBe(FAKE_API_ID)
    expect(req.headers.get('x-api-token')).toBe(FAKE_API_TOKEN)
    expectOnlyGuepex()
  })

  it('identifiants refusés : message au nom de Guepex', async () => {
    const res = await guepexAdapter.verify({ ...CREDS, apiToken: 'faux' })
    expect(res).toEqual({ ok: false, reason: 'invalid_key', message: 'API ID ou API token refusé par Guepex' })
    expectOnlyGuepex()
  })

  it('une URL glissée dans les identifiants est ignorée : l’URL vient de l’adaptateur', async () => {
    const forged = { ...CREDS, baseUrl: 'https://api.yalidine.app/v1/', api: { baseUrl: 'https://api.yalidine.app/v1/', name: 'Yalidine' } }
    await guepexAdapter.verify(forged)
    await guepexAdapter.findOriginalShipment(forged, 'CMD-1')
    expectOnlyGuepex()
  })

  it('vérification d’une réclamation : /parcels et /histories chez Guepex', async () => {
    fake.state.parcels.push(yalParcel({ tracking: 'gpx-AAA111', date_last_status: null }))
    fake.state.histories['gpx-AAA111'] = [{ status: 'Livré', date_status: '2026-11-30 15:00:00', reason: null }]
    expect(await guepexAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({
      status: 'found', shipment: { externalParcelId: 'gpx-AAA111', delivered: true, deliveredAt: new Date('2026-11-30T14:00:00Z') },
    })
    expect(fake.state.requests.map((r) => r.url.pathname)).toEqual(['/v1/parcels', '/v1/histories/gpx-AAA111'])
    expectOnlyGuepex()
  })

  it('suivi : statut, historique et colis retour d’échange chez Guepex', async () => {
    fake.state.parcels.push(stopdeskParcel({ order_id: 'CMD-1-ECH', last_status: 'En livraison' }))
    fake.state.parcels.push(yalParcel({ tracking: 'gpx-RET1', order_id: 'CMD-1-ECH', is_exchange: true }))
    fake.state.histories['gpx-AAA111'] = [{ status: 'En livraison', date_status: '2026-12-02 09:00:00', reason: null }]

    expect(await guepexAdapter.fetchParcelStatus!(CREDS, 'gpx-AAA111')).toMatchObject({ rawStatus: 'En livraison' })
    expect(await guepexAdapter.fetchParcelHistory!(CREDS, 'gpx-AAA111')).toHaveLength(1)
    expect(await guepexAdapter.findExchangeReturnParcel!(CREDS, 'gpx-AAA111')).toEqual({
      role: 'RETURN', externalParcelId: 'gpx-RET1', trackingNumber: 'gpx-RET1',
    })
    expectOnlyGuepex()
  })

  it('pagination : un lien suivant vers api.yalidine.app n’est pas suivi (identifiants jamais envoyés)', async () => {
    fake.respond({
      status: 200,
      body: { has_more: true, data: [], links: { next: 'https://api.yalidine.app/v1/histories/gpx-AAA111?page=2' } },
    })
    await expect(guepexAdapter.fetchParcelHistory!(CREDS, 'gpx-AAA111')).rejects.toMatchObject({ code: 'unexpected' })
    expect(fake.state.requests).toHaveLength(1)
    expectOnlyGuepex()
  })

  it('pagination : un lien suivant sur api.guepex.app est suivi', async () => {
    fake.respond({
      status: 200,
      body: { has_more: true, data: [{ status: 'En préparation', date_status: '2026-12-01 09:00:00', reason: null }],
        links: { next: 'https://api.guepex.app/v1/histories/gpx-AAA111?page=2' } },
    })
    fake.state.histories['gpx-AAA111'] = [{ status: 'Expédié', date_status: '2026-12-01 12:00:00', reason: null }]
    expect(await guepexAdapter.fetchParcelHistory!(CREDS, 'gpx-AAA111')).toHaveLength(2)
    expect(fake.state.requests).toHaveLength(2)
    expect(fake.state.requests[1].url.searchParams.get('page')).toBe('2')
    expectOnlyGuepex()
  })

  it('Yalidine, lui, appelle toujours api.yalidine.app', async () => {
    await yalidineAdapter.verify(CREDS)
    expect(hosts()).toEqual(['api.yalidine.app'])
  })
})

// ── Opérations ───────────────────────────────────────────────────────────────

describe('opérations (adaptateur)', () => {
  const opInput = (o: Partial<OperationInput> = {}): OperationInput => ({
    externalParcelId: 'gpx-AAA111', matchedProductSku: null, claimId: 'clm_000000000000000000gpx',
    amount: 0, quantity: 1, productId: null, catalogProduct: null, flowmercePrice: 8900,
    feePayer: 'VENDOR', recipient: RECIPIENT, ...o,
  })

  beforeEach(() => { fake.state.parcels.push(stopdeskParcel()) })

  it('échange : lecture du colis, du centre, puis POST https://api.guepex.app/v1/parcels', async () => {
    const body = await guepexAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())
    const ref = 'FLW-CLM_000000000000000000GPX-ECH'
    expect(body).toMatchObject({ order_id: ref, is_stopdesk: true, stopdesk_id: 31001, has_exchange: true })
    // Champ propre à Guepex, facultatif : jamais envoyé.
    expect(body).not.toHaveProperty('economic')

    const created = await guepexAdapter.createOperation(CREDS, 'EXCHANGE', body)
    expect(created.parcels[0]).toMatchObject({ role: 'NEW', externalParcelId: 'yal-NEW1' })
    const post = fake.state.requests.find((r) => r.method === 'POST')!
    expect(post.url.toString()).toBe('https://api.guepex.app/v1/parcels')
    expect(post.body).toEqual([expect.not.objectContaining({ economic: expect.anything() })])
    expectOnlyGuepex()
  })

  it('refus en point relais : message au nom de Guepex', async () => {
    Object.assign(fake.state.parcels[0], { is_stopdesk: 0, stopdesk_id: null })
    const err = await guepexAdapter.previewOperation(CREDS, 'EXCHANGE', { externalParcelId: 'gpx-AAA111', matchedProductSku: null }).catch((e) => e)
    expect(err.message).toContain('Chez Guepex')
    expect(err.message).toContain('votre espace Guepex')
    expect(err.message).not.toContain('Yalidine')
  })

  it('messages d’erreur au nom de Guepex', () => {
    const msg = (err: unknown, phase: 'read' | 'create' = 'read') => guepexAdapter.errorMessage(err, phase)
    expect(msg(new YalidineError('unauthorized', 401))).toBe('Identifiants Guepex refusés. Reconnectez Guepex dans Intégration livraison.')
    expect(msg(new YalidineError('rate_limited', 429))).toBe('Quota de requêtes Guepex atteint. Réessayez dans une minute.')
    expect(msg(new YalidineError('unreachable'))).toBe('Guepex est injoignable. Réessayez.')
    expect(msg(new YalidineError('timeout'), 'create')).toContain('Guepex n’a pas répondu à temps')
    expect(msg(new YalidineError('unexpected', 422, 'Centre fermé'))).toBe('Guepex a refusé la demande : Centre fermé')
    expect(guepexAdapter.messages.credentialsUnreadable).toBe('Les identifiants Guepex enregistrés ne peuvent plus être lus. Reconnectez Guepex.')
    // Yalidine garde ses textes.
    expect(yalidineAdapter.errorMessage(new YalidineError('unreachable'), 'read')).toBe('Yalidine est injoignable. Réessayez.')
  })
})

// ── De bout en bout (operations.ts, base en mémoire) ─────────────────────────

describe('de bout en bout', () => {
  const VENDOR = 'vendorG'
  const CLAIM  = 'clm_000000000000000000gpx'

  function seed(aiDecision = 'Exchange') {
    fake.state.parcels.push(stopdeskParcel())
    h.db.t.integrations.push({ id: 'intG', vendorId: VENDOR, provider: 'GUEPEX', isActive: true })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Ben Ali', customerPhone: '0555123456',
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'GUEPEX', externalParcelId: 'gpx-AAA111', matchedProductSku: null, verificationStatus: 'VERIFIED' },
    })
  }

  const create = () =>
    createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
      recipient: { firstName: 'Ahmed', lastName: 'Ben Ali', phone: '0555123456' },
    })

  it('échange créé chez Guepex : opération GUEPEX, identifiants Guepex lus, aucun appel à Yalidine', async () => {
    seed()
    expect((await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).ok).toBe(true)
    expect(await create()).toEqual({ ok: true, operationId: expect.any(String) })
    expect(h.db.t.operations).toMatchObject([{ provider: 'GUEPEX', type: 'EXCHANGE', requestStatus: 'CREATED' }])
    expect(h.mockCreds).toHaveBeenCalledWith(VENDOR, 'GUEPEX')
    expect(fake.state.requests.filter((r) => r.method === 'POST').map((r) => r.url.toString())).toEqual(['https://api.guepex.app/v1/parcels'])
    expectOnlyGuepex()
  })

  it('refus du transporteur : motif enregistré au nom de Guepex', async () => {
    seed()
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = { success: false, message: 'Centre fermé' }
    expect(await create()).toMatchObject({ ok: false, error: 'Guepex a refusé la demande : Centre fermé' })
    expect(h.db.t.operations).toMatchObject([{ requestStatus: 'FAILED', errorMessage: 'Guepex a refusé la demande : Centre fermé' }])
  })

  it('section logistique : transporteur nommé « Guepex »', async () => {
    seed('Refund')
    expect(await getClaimLogisticsView(CLAIM, VENDOR)).toMatchObject({ providerName: 'Guepex', stopdeskOnly: true })
  })
})

// ── Textes affichés ──────────────────────────────────────────────────────────

describe('textes : « Guepex » pour Guepex', () => {
  it('badge de vérification', () => {
    expect(shipmentStatusLabel('VERIFIED', 'GUEPEX')).toBe('Vérifiée Guepex')
  })

  it('notification client : nom du catalogue, point relais', () => {
    const ctx = { carrier: DELIVERY_PROVIDERS.GUEPEX.label, stopdesk: !!DELIVERY_ADAPTERS.GUEPEX.stopdeskOnly }
    const text = customerLogisticsText('EXCHANGE', 'created', 500, ctx).lines.join(' ')
    expect(text).toContain('par Guepex au point relais')
    expect(text).not.toContain('Yalidine')
  })
})
