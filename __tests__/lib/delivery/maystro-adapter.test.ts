// Maystro Delivery : adaptateur dédié, de bout en bout avec le code métier
// commun. Jamais d'appel réseau : `fetch` est remplacé par le faux serveur
// (fake-maystro.ts) ; la base est en mémoire (fake-db.ts).

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeMaystro, FAKE_MAYSTRO_KEY, LAMP, mstep, MUG, SHOES, type FakeMaystroOrder, type FakeMaystroStep } from './fake-maystro'
import { createFakeDb, type FakeDb } from './fake-db'

const h = vi.hoisted(() => ({
  db:                 null as unknown as FakeDb,
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockRateLimit:      vi.fn(),
  mockLog:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/prisma', () => ({ get prisma() { return h.db.prisma } }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: h.mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: h.mockMarkUnverified }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.mockRateLimit }))
vi.mock('@/lib/logger', () => ({ log: h.mockLog }))
vi.mock('@/lib/env', () => ({ env: { TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))

import { maystroAdapter, MaystroCredentialsSchema } from '@/lib/delivery/maystro/adapter'
import { cleanMaystroTracking, collectErrors, MaystroError, maystroRequest, resetMaystroLimiter } from '@/lib/delivery/maystro/client'
import { MAYSTRO_API_BASE, MAYSTRO_TEST_API_BASE, maystroApiBase } from '@/lib/delivery/maystro/config'
import { parseMaystroDate } from '@/lib/delivery/maystro/dates'
import { maystroPhone, maystroReference } from '@/lib/delivery/maystro/operations'
import { maystroDelivery, maystroStatePhase, maystroStates } from '@/lib/delivery/maystro/states'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { CARRIER_API_SUMMARIES, DELIVERY_DOCS } from '@/lib/delivery/docs'
import { AVAILABLE_DELIVERY_PROVIDER_KEYS, DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import { communeRequired } from '@/lib/delivery/types'
import {
  availableActions,
  confirmManualStep,
  createOperation,
  prepareOperation,
  searchCatalog,
  type CreateOperationInput,
} from '@/lib/delivery/operations'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { refreshClaimParcels } from '@/lib/delivery/parcel-polling'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'
import { DELIVERY_FORM_FIELDS } from '@/components/delivery/forms'

const CREDS   = { apiKey: FAKE_MAYSTRO_KEY }
const VENDOR  = 'vendorM'
const CLAIM   = 'clm_0000000000000maystro'
const PHONE   = '0555123456'
const ADDRESS = '12 rue des Oliviers'
const RECIPIENT = { firstName: 'Ahmed', lastName: 'Benali', phone: PHONE, address: ADDRESS }
const DELIVERED = new Date('2026-12-06T14:00:00.512Z')
let fake: ReturnType<typeof createFakeMaystro>

const posts = () => fake.state.requests.filter((r) => r.method === 'POST')

/** Toutes les requêtes vers la base fixe, avec la clé en en-tête, jamais dans l'URL. */
function expectOnlyMaystro() {
  expect(fake.state.requests.length).toBeGreaterThan(0)
  for (const r of fake.state.requests) {
    expect(r.url.toString().startsWith(MAYSTRO_API_BASE)).toBe(true)
    expect(r.headers.get('x-api-key')).toBe(FAKE_MAYSTRO_KEY)
    expect(r.headers.has('authorization')).toBe(false)
    expect(r.url.toString()).not.toContain(FAKE_MAYSTRO_KEY)
  }
}

/** Aucun journal ne contient la clé, un téléphone ou une adresse. */
function expectCleanLogs() {
  const logged = JSON.stringify([h.mockLog.info.mock.calls, h.mockLog.warn.mock.calls, h.mockLog.error.mock.calls])
  for (const secret of [FAKE_MAYSTRO_KEY, PHONE, ADDRESS]) expect(logged).not.toContain(secret)
}

beforeEach(() => {
  vi.clearAllMocks()
  resetMaystroLimiter()
  h.db = createFakeDb()
  fake = createFakeMaystro()
  vi.stubGlobal('fetch', vi.fn(fake.fetch))
  vi.stubEnv('MAYSTRO_TEST_API', '')
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'MAYSTRO' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
  h.mockRateLimit.mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

// ── Enregistrement ───────────────────────────────────────────────────────────

describe('enregistrement', () => {
  it('catalogue, adaptateur, documentation', () => {
    expect(DELIVERY_PROVIDERS.MAYSTRO).toMatchObject({
      label: 'Maystro Delivery', available: true, logo: { src: '/logos/carriers/maystro.svg' },
    })
    expect(AVAILABLE_DELIVERY_PROVIDER_KEYS).toContain('MAYSTRO')
    expect(DELIVERY_ADAPTERS.MAYSTRO).toBe(maystroAdapter)
    expect(CARRIER_API_SUMMARIES.MAYSTRO).toMatchObject({ baseUrl: `${MAYSTRO_API_BASE}api/`, tracking: 'polling', docs: ['maystro-api'] })
    expect(DELIVERY_DOCS['maystro-api']).toMatchObject({ file: 'maystro-api.md' })
  })

  it('capacités : seule la récupération à réparer est une étape manuelle', () => {
    expect({ ...maystroAdapter.capabilities }).toEqual({
      verifyShipment: true, exchange: true, refund: true, repairPickup: false,
      resend: true, autoWebhook: false, polling: true,
    })
    expect(maystroAdapter.manualSteps).toEqual({ REPAIR_PICKUP: 'PRODUCT_RECEIVED' })
    expect(maystroAdapter.parcelManualSteps).toEqual({ EXCHANGE: 'PRODUCT_RECEIVED' })
    expect(maystroAdapter.webhook).toBeUndefined()
  })

  it('identifiant : clé `ak_…` ; ancien jeton refusé, sans citer la valeur', () => {
    expect(MaystroCredentialsSchema.parse({ apiKey: ` ${FAKE_MAYSTRO_KEY} ` })).toEqual(CREDS)
    const old = MaystroCredentialsSchema.safeParse({ apiKey: 'a1b2c3d4'.repeat(5) })
    expect(old.success).toBe(false)
    expect(old.error?.issues[0].message).toContain('ak_')
    expect(old.error?.issues[0].message).not.toContain('a1b2c3d4')
    for (const apiKey of ['', 'ak_', 'ak_12_a b', `${FAKE_MAYSTRO_KEY}\nX-Autre: 1`]) {
      expect(MaystroCredentialsSchema.safeParse({ apiKey }).success).toBe(false)
    }
  })

  it('formulaire : un seul champ, secret jamais en clair, permissions et durée annoncées', () => {
    const html = renderToStaticMarkup(createElement(DELIVERY_FORM_FIELDS.MAYSTRO, { idPrefix: 'x', disabled: false }))
    const inputs = html.match(/<input[^>]*>/g)!
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toContain('name="apiKey"')
    expect(inputs[0]).toContain('type="password"')
    expect(html).toMatch(/90 jours/)
    expect(html).toMatch(/Commandes/)
  })

  it('affichage : clé masquée', () => {
    expect(JSON.stringify(maystroAdapter.display(CREDS))).not.toContain(FAKE_MAYSTRO_KEY)
  })
})

// ── Adresse de l'API ─────────────────────────────────────────────────────────

describe('adresse de l’API', () => {
  it('serveur réel par défaut ; serveur de test sur réglage, jamais en production', () => {
    vi.stubEnv('VERCEL_ENV', '')
    expect(maystroApiBase()).toBe(MAYSTRO_API_BASE)
    vi.stubEnv('MAYSTRO_TEST_API', 'true')
    expect(maystroApiBase()).toBe(MAYSTRO_TEST_API_BASE)
    vi.stubEnv('MAYSTRO_TEST_API', 'https://ailleurs.example')
    expect(maystroApiBase()).toBe(MAYSTRO_API_BASE)
    vi.stubEnv('MAYSTRO_TEST_API', 'true')
    vi.stubEnv('VERCEL_ENV', 'production')
    expect(maystroApiBase()).toBe(MAYSTRO_API_BASE)
  })

  it.each(['https://ailleurs.example/api/orders/', '//ailleurs.example/api/orders/', 'api/orders', '../admin/'])(
    'chemin refusé sans appel : %s', async (path) => {
      await expect(maystroRequest(path, CREDS)).rejects.toBeInstanceOf(MaystroError)
      expect(fake.state.requests.filter((r) => r.url.origin !== new URL(MAYSTRO_API_BASE).origin)).toEqual([])
    })
})

// ── Connexion ────────────────────────────────────────────────────────────────

describe('connexion', () => {
  it('toutes les lectures permises : n° de boutique, aucune écriture', async () => {
    expect(await maystroAdapter.verify(CREDS)).toEqual({ ok: true, accountName: 'Boutique n° 4321' })
    expect(posts()).toEqual([])
    expect(fake.state.requests).toHaveLength(8)
    expectOnlyMaystro()
  })

  it('permissions manquantes (403) : nommées, la clé n’est pas dite refusée', async () => {
    fake.state.missing = new Set(['order_history_get', 'product_list'])
    const res = await maystroAdapter.verify(CREDS)
    expect(res).toMatchObject({ ok: false, reason: 'missing_scope', message: expect.stringMatching(/order_history_get, product_list/) })
  })

  it.each([
    ['clé refusée ou expirée', { status: 401, body: { detail: 'API key is revoked or expired.' } }, 'invalid_key'],
    ['quota',                  { status: 429, body: { detail: 'Requête ralentie. Expected available in 12 seconds.' } }, 'rate_limited'],
    ['panne',                  { status: 503, body: {} }, 'unreachable'],
    ['refus inattendu',        { status: 400, body: { detail: 'non' } }, 'unexpected'],
  ])('%s', async (_l, response, reason) => {
    fake.program('GET api/orders/', response)
    expect(await maystroAdapter.verify(CREDS)).toMatchObject({ ok: false, reason })
    expect(fake.state.requests).toHaveLength(1)
  })

  it('message d’erreur de l’API : clé retirée', async () => {
    fake.program('GET api/orders/', { status: 400, body: { detail: `Key ${FAKE_MAYSTRO_KEY} is wrong` } })
    const err = await maystroRequest('api/orders/', CREDS).catch((e: MaystroError) => e) as MaystroError
    expect(err).toMatchObject({ code: 'unexpected', status: 400 })
    expect(err.detail).toContain('is wrong')
    expect(JSON.stringify([err.detail, err.diagnostic, err.message, err.orderErrors.length])).not.toContain(FAKE_MAYSTRO_KEY)
  })
})

// ── Vérification de la commande d'origine ────────────────────────────────────

const verify = (o: { orderId?: string; trackingNumber?: string | null; phone?: string | null } = {}) =>
  verifyClaimShipment({
    vendorId: VENDOR, orderId: o.orderId ?? 'CMD-1', customerPhone: o.phone === undefined ? PHONE : o.phone,
    productSku: null, productName: 'Nike Air Max 42', trackingNumber: o.trackingNumber, orderDate: null,
  })

describe('vérification', () => {
  it('livrée, par n° de suivi (préfixe « MD- » accepté) : VERIFIED, date du statut 41', async () => {
    const o = fake.add()
    expect(await verify({ trackingNumber: ` md-${o.display_id} ` })).toMatchObject({
      outcome:  'recorded',
      shipment: {
        provider: 'MAYSTRO', externalParcelId: o.id, trackingNumber: o.display_id, verificationStatus: 'VERIFIED',
        deliveredAt: DELIVERED, flags: [], matchedProductSku: SHOES, matchedProductName: 'Nike Air Max 42',
      },
    })
    expectOnlyMaystro()
    expectCleanLogs()
  })

  it.each([['CMD-1', 'CMD-1'], ['#1001', '1001'], ['1001', '#1001']])(
    'livrée, par n° de commande : « %s » chez Maystro, « %s » dans la réclamation', async (external_id, orderId) => {
      const o = fake.add({ external_id })
      expect(await verify({ orderId })).toMatchObject({ shipment: { externalParcelId: o.id, verificationStatus: 'VERIFIED' } })
    })

  it('aucune commande sous ce n° : non vérifiée, jamais refusée', async () => {
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('filtre ignoré par Maystro : la mauvaise commande n’est jamais retenue, la bonne est retrouvée', async () => {
    fake.state.ignoreFilter = true
    fake.add({ external_id: 'AUTRE-1' })
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { externalParcelId: null, verificationStatus: 'UNVERIFIED' } })
    const good = fake.add()
    fake.add({ external_id: 'AUTRE-2' })
    expect(await verify()).toMatchObject({ shipment: { externalParcelId: good.id, verificationStatus: 'VERIFIED' } })
  })

  it('filtre ignoré et liste trop longue : recherche incomplète, pas « introuvable »', async () => {
    fake.state.ignoreFilter = true
    for (let i = 0; i < 450; i++) fake.add({ external_id: `AUTRE-${i}` }, [])
    const lookup = await maystroAdapter.findOriginalShipment(CREDS, 'CMD-1', { trackingNumber: '999999999999999' })
    expect(lookup).toEqual({ status: 'incomplete', code: 'search_truncated', parcel: null })
    expect(await maystroAdapter.findShipmentByTracking!(CREDS, '999999999999999', {})).toMatchObject({ status: 'error', code: 'search_incomplete' })
  })

  it.each([
    ['sans référence',   'external_id'],
    ['sans identifiant', 'id'],
  ])('ligne de liste %s : jamais « aucune commande »', async (_l, field) => {
    const row = Object.fromEntries(Object.entries(fake.add()).filter(([key]) => key !== field))
    const list = { status: 200, body: { count: 1, next: null, previous: null, results: [row] } }
    fake.program('GET api/orders/', list, list, list)
    expect(await maystroAdapter.findOriginalShipment(CREDS, 'CMD-9')).toMatchObject({ status: 'incomplete' })
    await expect(maystroAdapter.findExistingOperation(CREDS, 'REPAIR_RESEND', {
      reference: maystroReference(CLAIM, 'REPAIR_RESEND'), since: new Date(),
    })).rejects.toMatchObject({ code: 'search_incomplete' })
  })

  it('référence différente : non vérifiée ; vide : rien à comparer, vérifiée', async () => {
    const other = fake.add({ external_id: 'AUTRE-9' })
    expect(await verify({ trackingNumber: other.display_id })).toMatchObject({
      outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', flags: expect.arrayContaining(['REFERENCE_MISMATCH']) },
    })
    const empty = fake.add({ external_id: null })
    expect(await verify({ trackingNumber: empty.display_id })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED' } })
  })

  it.each([
    ['en livraison',      31, [mstep(31, '2026-12-06T09:00:00+01:00'), mstep(4, '2026-12-01T10:00:00+01:00')], 'PARCEL_NOT_DELIVERED'],
    ['au stop desk',      33, [mstep(33, '2026-12-06T09:00:00+01:00')],                                       'PARCEL_NOT_DELIVERED'],
    ['annulée',           50, [mstep(50, '2026-12-06T09:00:00+01:00')],                                       'PARCEL_RETURNED'],
    ['revenue au magasin', 52, [mstep(52, '2026-12-08T09:00:00+01:00'), mstep(50, '2026-12-06T09:00:00+01:00')], 'PARCEL_RETURNED'],
  ] as [string, number, FakeMaystroStep[], string][])('%s : refusée', async (_l, status, history, code) => {
    const o = fake.add({ status }, history)
    expect(await verify({ trackingNumber: o.display_id })).toMatchObject({ outcome: 'blocked', code })
  })

  it.each([
    ['livrée puis revenue', 52, [mstep(52, '2026-12-09T09:00:00+01:00'), mstep(41, '2026-12-06T09:00:00+01:00')]],
    ['« Non reçue »',       53, [mstep(53, '2026-12-09T09:00:00+01:00')]],
    ['statut inconnu',      77, [mstep(77, '2026-12-09T09:00:00+01:00')]],
  ] as [string, number, FakeMaystroStep[]][])('%s : non vérifiée, à traiter à la main', async (_l, status, history) => {
    const o = fake.add({ status }, history)
    expect(await verify({ trackingNumber: o.display_id })).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('annulée puis renvoyée sous le même n° : la livrée est retenue ; deux livrées : aucun choix', async () => {
    fake.add({ status: 50 }, [mstep(50, '2026-12-02T09:00:00+01:00')])
    const good = fake.add()
    expect(await verify()).toMatchObject({ shipment: { externalParcelId: good.id, verificationStatus: 'VERIFIED' } })
    fake.add()
    expect(await maystroAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'multiple', count: 3 })
  })

  it('remboursement Maystro : jamais une commande d’origine', async () => {
    const refund = fake.add({ is_refund: true })
    expect(await maystroAdapter.findOriginalShipment(CREDS, 'CMD-1', { trackingNumber: refund.display_id })).toEqual({ status: 'not_found' })
    expect(await maystroAdapter.findShipmentByTracking!(CREDS, refund.display_id, {})).toEqual({ status: 'not_found' })
  })

  it('commande d’échange : le produit repris n’est pas celui que le client a reçu', async () => {
    const o = fake.add({ is_exchange: true, details: [
      { product: MUG, description: 'Ancien', quantity: 1, is_exchange: true },
      { product: SHOES, description: 'Nike Air Max 42', quantity: 1, is_exchange: false },
    ] })
    expect(await maystroAdapter.findShipmentByTracking!(CREDS, o.display_id, {})).toMatchObject({
      status: 'found', shipment: { products: [{ productSku: SHOES }] },
    })
  })

  it('panne et permission manquante : non vérifiée ; clé expirée : « à reconnecter »', async () => {
    const o = fake.add()
    fake.program('GET api/orders/', { status: 503, body: {} })
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
    fake.state.missing = new Set(['order_history_get'])
    expect(await verify()).toMatchObject({ shipment: { externalParcelId: o.id, verificationStatus: 'UNVERIFIED' } })
    expect(h.mockMarkUnverified).not.toHaveBeenCalled()
    fake.program('GET api/orders/', { status: 401, body: { detail: 'API key is revoked or expired.' } })
    await verify()
    expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, 'MAYSTRO')
    expectCleanLogs()
  })

  it('portail sans compte : lue par n° de suivi, téléphones et n° de commande rendus', async () => {
    const o = fake.add({ customer_phone2: '0661000000' })
    expect(await maystroAdapter.findShipmentByTracking!(CREDS, o.display_id, {})).toMatchObject({
      status:   'found',
      shipment: {
        externalParcelId: o.id, trackingNumber: o.display_id, delivered: true, returned: false, deliveredAt: DELIVERED,
        customerPhones: [PHONE, '0661000000'], orderReference: 'CMD-1',
      },
    })
    expect(await maystroAdapter.findShipmentByTracking!(CREDS, '000000000000000', {})).toEqual({ status: 'not_found' })
    const before = fake.state.requests.length
    expect(await maystroAdapter.findShipmentByTracking!(CREDS, '../x', {})).toEqual({ status: 'not_found' })
    expect(fake.state.requests).toHaveLength(before)
  })
})

// ── Opérations ───────────────────────────────────────────────────────────────

describe('opérations', () => {
  let original: FakeMaystroOrder

  function seed(aiDecision: string, o: Partial<FakeMaystroOrder> = {}, history?: FakeMaystroStep[]) {
    original = fake.add(o, history)
    h.db.t.integrations.push({ id: 'intM', vendorId: VENDOR, provider: 'MAYSTRO', isActive: true, carrierKey: null })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Benali', customerPhone: PHONE,
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'MAYSTRO', externalParcelId: original.id, matchedProductSku: SHOES, verificationStatus: 'VERIFIED' },
    })
  }
  const STOP_DESK = { delivery_type: 2, destination_text: null, commune_id: '554', commune: 'Alger Centre' }
  const claimRow = async () => (await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }))! as never
  const last = () => fake.state.orders.at(-1)!
  const create = (o: Partial<CreateOperationInput> = {}) => createOperation({
    vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
    recipient: null, deliveryMode: 'HOME', ...o,
  })

  it('échange, fenêtre : coordonnées connues, tarifs et stop desk de la wilaya, aucune écriture', async () => {
    seed('Exchange')
    expect(availableActions(await claimRow(), true)).toEqual(['EXCHANGE'])
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({
      ok:    true,
      draft: {
        followUpStep: 'PRODUCT_RECEIVED', amounts: { VENDOR: 0, CUSTOMER: 400 }, amountEditable: true, estimatedFees: 400,
        products: [{ productId: SHOES, name: 'Nike Air Max 42' }], preselectedProductId: SHOES,
        deliveryMode: {
          value: 'HOME', detected: true, fees: { HOME: 400, STOP_DESK: 300 }, desk: '554',
          desks: [{ code: '554', name: 'Alger - Stop desk Maystro', fee: 300 }],
          note:  expect.stringMatching(/à domicile.*400 DA.*solde/),
        },
      },
    })
    expect(prep.ok && prep.draft).not.toHaveProperty('recipient')
    expect(prep.ok && prep.draft.deliveryMode).not.toHaveProperty('communes')
    expect(posts()).toEqual([])
    expectOnlyMaystro()
  })

  it('commande d’origine en stop desk : destinataire demandé, commune à choisir pour le domicile', async () => {
    seed('Exchange', STOP_DESK)
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({
      ok:    true,
      draft: {
        estimatedFees: 300, recipient: { firstName: 'Ahmed', phone: PHONE, address: '' },
        deliveryMode: { value: 'STOP_DESK', desk: '554', communes: [{ name: 'Alger Centre' }, { name: 'Ben Aknoun' }, { name: 'Hydra' }] },
      },
    })
    const choice = prep.ok ? prep.draft.deliveryMode : undefined
    expect(communeRequired(choice, 'STOP_DESK')).toBe(false)
    expect(communeRequired(choice, 'HOME')).toBe(true)
  })

  it('tarifs et stop desks indisponibles : la fenêtre s’ouvre, à domicile', async () => {
    seed('Exchange')
    fake.program('GET api/base/delivery-options/', { status: 503, body: {} }, { status: 503, body: {} }, { status: 503, body: {} })
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({ ok: true, draft: { estimatedFees: null, deliveryMode: { value: 'HOME', desks: [], note: expect.stringContaining('indisponible') } } })
  })

  it('boutique sans tarif (compte de démonstration) : annoncé dans la fenêtre, refus traduit à la création', async () => {
    seed('Exchange')
    fake.state.prices = {}
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({
      ok: true, draft: { deliveryMode: { desks: [], note: expect.stringMatching(/Aucun tarif/) } },
    })
    expect(await create()).toMatchObject({ ok: false, code: 'zr', error: expect.stringMatching(/Aucun tarif/) })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
  })

  it('échange à domicile : une commande, ancien produit repris et nouveau livré', async () => {
    seed('Exchange')
    expect(await create({ amount: 400, feePayer: 'CUSTOMER' })).toEqual({ ok: true, operationId: expect.any(String) })
    expect(posts()).toHaveLength(1)
    expect(posts()[0].url.pathname).toBe('/api/create-exchange/')
    expect(posts()[0].body).toEqual({
      external_id: maystroReference(CLAIM, 'EXCHANGE'), old_order: original.id, is_exchange: true, product_price: 400,
      customer_name: 'Ahmed Benali', customer_phone: PHONE, destination_text: ADDRESS, commune: 575, delivery_type: 1, express: false,
      note_to_driver: expect.stringContaining('échange'),
      details: [
        { product: SHOES, quantity: 1, is_exchange: true },
        { product: SHOES, quantity: 1, is_exchange: false },
      ],
    })
    expect(h.db.t.operations).toMatchObject([{
      provider: 'MAYSTRO', type: 'EXCHANGE', requestStatus: 'CREATED', manualStep: 'PRODUCT_RECEIVED', deliveryPrice: 400, errorMessage: null,
    }])
    expect(h.db.t.parcels).toMatchObject([{ role: 'NEW', externalParcelId: last().id, trackingNumber: last().display_id, rawStateName: 'Créée' }])
    expectOnlyMaystro()
    expectCleanLogs()
  })

  it('échange vers un autre produit : du catalogue ou de la commande, le produit réclamé est repris', async () => {
    seed('Exchange', { details: [
      { product: SHOES, description: 'Nike Air Max 42', quantity: 2 },
      { product: MUG, description: 'Tasse', quantity: 1 },
    ] })
    const found = await searchCatalog(VENDOR, CLAIM, 'lampe')
    expect(found).toEqual({ ok: true, products: [expect.objectContaining({ productId: LAMP, name: 'Lampe de bureau', price: null })] })
    expect(await create({ quantity: 3 })).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('(2)') })
    expect(await create({ quantity: 2, catalogProduct: found.ok ? found.products[0] : null })).toMatchObject({ ok: true })
    expect(posts()[0].body).toMatchObject({ details: [
      { product: SHOES, quantity: 2, is_exchange: true },
      { product: LAMP, quantity: 2, is_exchange: false },
    ] })
  })

  it('échange en stop desk : la commune du bureau le désigne', async () => {
    seed('Exchange')
    expect(await create({ deliveryMode: 'STOP_DESK', stationCode: '554' })).toMatchObject({ ok: true })
    expect(posts()[0].body).toMatchObject({ delivery_type: 2, commune: 554, destination_text: ADDRESS })
  })

  it('stop desk d’origine, renvoyé à domicile : commune choisie dans la wilaya', async () => {
    seed('Exchange', STOP_DESK)
    expect(await create({ recipient: RECIPIENT })).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('commune') })
    expect(await create({ recipient: RECIPIENT, commune: 'Oran' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(posts()).toEqual([])
    expect(await create({ recipient: RECIPIENT, commune: 'Hydra' })).toMatchObject({ ok: true })
    expect(posts()[0].body).toMatchObject({ delivery_type: 1, commune: 580, destination_text: ADDRESS })
  })

  it('stop desk d’origine, renvoyé en stop desk : adresse remplie, obligatoire chez Maystro', async () => {
    seed('Exchange', STOP_DESK)
    expect(await create({ recipient: { ...RECIPIENT, address: '' }, deliveryMode: 'STOP_DESK', stationCode: '554' })).toMatchObject({ ok: true })
    expect(posts()[0].body).toMatchObject({ delivery_type: 2, commune: 554, destination_text: expect.stringContaining('Stop desk') })
  })

  it.each([
    ['bureau d’une autre wilaya', { deliveryMode: 'STOP_DESK', stationCode: '1020' }, /wilaya/],
    ['stop desk sans bureau',     { deliveryMode: 'STOP_DESK' },                      /bureau/],
    ['téléphone invalide',        { recipient: { ...RECIPIENT, phone: '12345' } },    /Téléphone/],
    ['domicile sans adresse',     { recipient: { ...RECIPIENT, address: '' } },       /adresse/],
    ['produit étranger',          { productId: LAMP },                                /pas dans la commande/],
  ] as [string, Partial<CreateOperationInput>, RegExp][])('%s : refusé avant toute création', async (_l, o, error) => {
    seed('Exchange')
    expect(await create(o)).toMatchObject({ ok: false, code: 'invalid', error: expect.stringMatching(error) })
    expect(posts()).toEqual([])
    expect(h.db.t.operations).toHaveLength(0)
  })

  it.each([
    ['déjà échangée',       { exchanged_for_order: 'x' },            /déjà été échangée/],
    ['déjà remboursée',     { refunded_for_order: 'x' },             /déjà été échangée ou remboursée/],
    ['pas livrée',          { status: 31 },                          /commande livrée/],
    ['boutique Premium',    { store: { stock_managed: true } },      /Premium/],
    ['wilaya inconnue',     { wilaya_id: null, wilaya: 'Alger' },    /Wilaya/],
  ] as [string, Partial<FakeMaystroOrder>, RegExp][])('commande d’origine %s : refusé clairement, rien n’est créé', async (_l, o, error) => {
    seed('Exchange', o)
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: false, error: expect.stringMatching(error) })
    expect(await create()).toMatchObject({ ok: false, code: 'invalid', error: expect.stringMatching(error) })
    expect(posts()).toEqual([])
  })

  it('boutique Premium reconnue à son parcours (statut 11)', async () => {
    seed('Exchange', { store: null }, [mstep(41, '2026-12-06T15:00:00+01:00'), mstep(11, '2026-12-01T10:00:00+01:00')])
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: false, error: expect.stringContaining('Premium') })
  })

  it('solde insuffisant (code 10) : échec certain, message clair, relance possible', async () => {
    seed('Exchange')
    fake.state.balance = 100
    expect(await create()).toMatchObject({ ok: false, code: 'zr', error: expect.stringContaining('solde') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(h.db.t.parcels).toHaveLength(0)
    expect(await create({ amount: 400 })).toMatchObject({ ok: true })
    expect(h.db.t.parcels).toHaveLength(1)
  })

  it('permission de création manquante (403) : échec certain, la connexion reste active', async () => {
    seed('Exchange')
    fake.state.missing = new Set(['exchange_create'])
    expect(await create()).toMatchObject({ ok: false, error: expect.stringContaining('permission') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(h.mockMarkUnverified).not.toHaveBeenCalled()
  })

  it.each([
    ['délai dépassé',        'hang' as const],
    ['201 avec le code 60',  { status: 201, body: { detail: 'unexpected exception: A DB constraint was violated.', code: 60 } }],
    ['201 sans n° de suivi', { status: 201, body: { id: '3f6c1a2e-8b4d-4c7a-9e21-5d0b7f3a9c41' } }],
    ['panne 500',            { status: 500, body: {} }],
  ])('%s à la création : issue inconnue, jamais recréée', async (_l, response) => {
    seed('Exchange')
    if (response === 'hang') {
      const realTimeout = AbortSignal.timeout.bind(AbortSignal)
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(30))
    }
    fake.program('POST api/create-exchange/', response)
    expect(await create()).toMatchObject({ ok: false, code: 'uncertain' })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN', externalReference: maystroReference(CLAIM, 'EXCHANGE') })
    expect(await create()).toMatchObject({ ok: false })
    expect(posts()).toHaveLength(1)
  })

  it('201 avec `success: false` : refus certain', async () => {
    seed('Refund')
    fake.program('POST api/refunds/', { status: 201, body: { id: null, tracking: null, success: false, errors: [{ detail: 'duplicate', code: 55 }] } })
    expect(await create({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false, code: 'zr', error: expect.stringContaining('24 heures') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
  })

  it('recherche par référence : rattachée ; annulée ignorée ; plusieurs : refus ; incomplète : jamais « aucune »', async () => {
    const reference = maystroReference(CLAIM, 'EXCHANGE')
    const find = (type: 'EXCHANGE' | 'REFUND' = 'EXCHANGE') => maystroAdapter.findExistingOperation(CREDS, type, { reference, since: new Date() })
    expect(await find()).toBeNull()
    fake.add({ external_id: reference, status: 50 }, [])
    expect(await find()).toBeNull()
    // Remboursement au statut 50 : le produit est peut-être récupéré.
    expect(await find('REFUND')).toMatchObject({ parcels: [{ role: 'RETURN', initialState: 'Annulée ou produit récupéré' }] })
    const mine = fake.add({ external_id: reference, status: 31 }, [])
    expect(await find()).toMatchObject({ parcels: [{ role: 'NEW', externalParcelId: mine.id, trackingNumber: mine.display_id, initialState: 'Expédiée' }] })
    fake.add({ external_id: reference, status: 4 }, [])
    await expect(find()).rejects.toThrow(/Plusieurs commandes/)

    fake.state.orders = []
    fake.state.ignoreFilter = true
    for (let i = 0; i < 450; i++) fake.add({ external_id: `AUTRE-${i}` }, [])
    await expect(find()).rejects.toMatchObject({ code: 'search_incomplete' })
    fake.program('GET api/orders/', { status: 200, body: {} })
    await expect(find()).rejects.toBeInstanceOf(MaystroError)
  })

  it('remboursement : le livreur rend l’argent, terminé au retour du produit', async () => {
    seed('Refund')
    expect(availableActions(await claimRow(), true)).toEqual(['REFUND'])
    expect(await prepareOperation(VENDOR, CLAIM, 'REFUND')).toMatchObject({
      ok: true, draft: { productChoice: true, preselectedProductId: SHOES, amounts: { VENDOR: 8900 }, deliveryMode: { note: expect.stringContaining('solde') } },
    })
    expect(await create({ type: 'REFUND', amount: 0 })).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('montant') })
    expect(await create({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: true })
    expect(posts()).toHaveLength(1)
    expect(posts()[0].url.pathname).toBe('/api/refunds/')
    expect(posts()[0].body).toMatchObject({ old_order: original.id, is_refund: true, product_price: 8900, details: [{ product: SHOES, quantity: 1 }] })
    expect(h.db.t.parcels).toMatchObject([{ role: 'RETURN', rawStateName: 'Prête pour livraison' }])
    expect(h.db.t.operations[0]).toMatchObject({ manualStep: null, logisticStatus: 'CREATED' })

    const { id } = last()
    const view = async () => (await getClaimLogisticsView(CLAIM, VENDOR)).operations[0]
    fake.advance(id, 31, '2026-12-21T09:00:00.000000+01:00')
    fake.advance(id, 50, '2026-12-21T11:00:00.000000+01:00')
    await refreshClaimParcels(CLAIM)
    expect(await view()).toMatchObject({ logisticStatus: 'IN_PROGRESS', parcels: [{ stateLabel: 'Récupéré chez le client' }] })
    fake.advance(id, 51, '2026-12-22T09:00:00.000000+01:00')
    fake.advance(id, 52, '2026-12-23T09:00:00.000000+01:00')
    await refreshClaimParcels(CLAIM)
    expect(await view()).toMatchObject({ logisticStatus: 'COMPLETED', parcels: [{ stateLabel: 'Revenu chez le marchand' }] })
  })

  it('remboursement au statut 50 sans passage du livreur : rien n’est conclu, à vérifier', async () => {
    seed('Refund')
    await create({ type: 'REFUND', amount: 8900 })
    fake.advance(last().id, 50, '2026-12-21T11:00:00.000000+01:00')
    await refreshClaimParcels(CLAIM)
    expect((await getClaimLogisticsView(CLAIM, VENDOR)).operations[0]).toMatchObject({
      logisticStatus: 'IN_PROGRESS', parcels: [{ stateLabel: expect.stringContaining('vérifiez dans Maystro') }],
    })
  })

  it('réparation : produit reçu (étape manuelle, aucun appel), puis renvoi', async () => {
    seed('Repair')
    expect(await create({ type: 'REPAIR_PICKUP', deliveryMode: null })).toMatchObject({ ok: true })
    expect(fake.state.requests).toHaveLength(0)
    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
    expect(availableActions(await claimRow(), true)).toEqual(['REPAIR_RESEND'])
    expect(await create({ type: 'REPAIR_RESEND' })).toMatchObject({ ok: true })
    expect(posts()[0].url.pathname).toBe('/api/orders/')
    expect(posts()[0].body).toMatchObject({ total_price: 0, external_id: maystroReference(CLAIM, 'REPAIR_RESEND'), details: [{ product: SHOES, quantity: 1 }] })
    expect(posts()[0].body).not.toHaveProperty('old_order')
  })

  it('suivi d’un échange : inconnu conservé, livré puis retour de l’ancien produit, terminé à « Produit reçu »', async () => {
    seed('Exchange')
    await create()
    const { id } = last()
    fake.advance(id, 31, '2026-12-21T09:00:00.000000+01:00')
    fake.advance(id, 77, '2026-12-21T10:00:00.000000+01:00')
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'Expédiée', isReturn: false }])
    expect(h.db.t.parcelEvents.map((e) => e.stateName)).toEqual(expect.arrayContaining(['Créée', 'Expédiée', 'Statut 77']))

    fake.advance(id, 41, '2026-12-21T11:00:00.000000+01:00')
    fake.advance(id, 10, '2026-12-21T12:00:00.000000+01:00')
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'Livrée', isReturn: false }])
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'IN_PROGRESS' })
    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'COMPLETED' })
  })

  it('échange annulé : échec', async () => {
    seed('Exchange')
    await create()
    fake.advance(last().id, 50, '2026-12-21T09:00:00.000000+01:00')
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'FAILED' })
  })

  it('statut à la demande : dernier état connu', async () => {
    const o = fake.add()
    expect(await maystroAdapter.fetchParcelStatus!(CREDS, o.id)).toEqual({ rawStatus: 'Livrée', isReturn: false, updatedAt: DELIVERED })
    expect(await maystroAdapter.fetchParcelStatus!(CREDS, '3f6c1a2e-8b4d-4c7a-9e21-999999999999')).toEqual({ rawStatus: null, isReturn: null, updatedAt: null })
  })
})

// ── Fonctions pures ──────────────────────────────────────────────────────────

describe('fonctions pures', () => {
  it('dates : microsecondes et décalage ; illisible : null', () => {
    expect(parseMaystroDate('2026-03-14T15:42:10.512000+01:00')).toEqual(new Date('2026-03-14T14:42:10.512Z'))
    expect(parseMaystroDate('2026-03-14T15:42:10+01:00')).toEqual(new Date('2026-03-14T14:42:10Z'))
    expect(parseMaystroDate('2026-03-14T15:42:10')).toEqual(new Date('2026-03-14T14:42:10Z'))
    for (const v of ['', null, 'hier', '2026-02-30T10:00:00+01:00', '2026-03-14']) expect(parseMaystroDate(v)).toBeNull()
  })

  it('n° de suivi et téléphone', () => {
    expect(cleanMaystroTracking(' md-172316976800001 ')).toBe('172316976800001')
    for (const v of ['', null, 'ab', 'a/b/c/d', '1'.repeat(70)]) expect(cleanMaystroTracking(v)).toBeNull()
    expect(maystroPhone('+213 555 12 34 56')).toBe('0555123456')
    expect(maystroPhone('021234567')).toBe('021234567')
    expect(maystroPhone('12345')).toBeNull()
  })

  it('erreurs : toutes les formes documentées', () => {
    expect(collectErrors({ errors: [{ detail: 'a', code: 40 }] })).toEqual([{ code: 40, detail: 'a' }])
    expect(collectErrors([{ detail: 'a', code: '10' }])).toEqual([{ code: 10, detail: 'a' }])
    expect(collectErrors(['a', 'b'])).toEqual([{ code: null, detail: 'a' }, { code: null, detail: 'b' }])
    expect(collectErrors({ detail: ['a'], code: ['90'] })).toEqual([{ code: 90, detail: 'a' }])
    expect(collectErrors({ non_field_errors: ['a'] })).toEqual([{ code: null, detail: 'a' }])
    expect(collectErrors({ errors: { commune: ['a'] } })).toEqual([{ code: null, detail: 'a' }])
    expect(collectErrors(null)).toEqual([])
  })

  it('étapes : sens du statut 50 selon le colis', () => {
    expect(maystroStatePhase('Annulée', 'NEW')).toBe('FAILED')
    expect(maystroStatePhase('Annulée', 'RETURN')).toBe('UNKNOWN')
    expect(maystroStatePhase('Produit récupéré', 'RETURN')).toBe('PICKED_UP')
    expect(maystroStatePhase('Produit récupéré', 'NEW')).toBe('FAILED')
    expect(maystroStatePhase('Retournée', 'RETURN')).toBe('BACK_TO_VENDOR')
    expect(maystroStatePhase('Prête pour livraison', 'RETURN')).toBe('CREATED')
    expect(maystroStatePhase(null)).toBe('CREATED')
    expect(maystroStatePhase('Statut 77')).toBe('UNKNOWN')
    expect(maystroStates([15, 31, 50]).map((s) => s.rawStatus)).toEqual(['Prête pour livraison', 'Expédiée', 'Produit récupéré'])
    expect(maystroStates([4, 31, 50]).at(-1)).toMatchObject({ rawStatus: 'Annulée', keepState: false })
    expect(maystroStates([4, 41, 52]).at(-1)).toMatchObject({ rawStatus: 'Retournée', keepState: true })
  })

  it('livraison : livrée, annulée puis livrée, jamais conclue sur un statut inconnu', () => {
    expect(maystroDelivery(41, [4, 31, 41])).toBe('delivered')
    expect(maystroDelivery(41, [4, 50, 31, 41])).toBe('delivered')
    expect(maystroDelivery(41, [])).toBe('delivered')
    expect(maystroDelivery(51, [4, 41, 51])).toBe('returned_after_delivery')
    expect(maystroDelivery(50, [4, 50])).toBe('returned')
    expect(maystroDelivery(4, [4])).toBe('not_delivered')
    expect(maystroDelivery(null, [])).toBe('unknown')
  })
})
