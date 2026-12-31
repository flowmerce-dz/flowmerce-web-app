// MDM Express : adaptateur dédié, de bout en bout avec le code métier commun.
// Jamais d'appel réseau : `fetch` est remplacé par le faux serveur MDM
// (fake-mdm.ts) ; la base est en mémoire (fake-db.ts). Clés, boutiques, colis
// et clients : tous inventés.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createFakeMdm,
  FAKE_MDM_CITY,
  FAKE_MDM_KEY,
  FAKE_MDM_STORE,
  mdmError,
  mdmParcel,
  type FakeMdmParcel,
} from './fake-mdm'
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

import { mdmAdapter, MdmCredentialsSchema, MDM_VERIFY_MESSAGES } from '@/lib/delivery/mdm/adapter'
import { MDM_API_BASE, MdmError, mdmRequest, parseMdmDate, readMdmParcel, resetMdmLimiter } from '@/lib/delivery/mdm/client'
import { mdmCreationPhone, mdmReference } from '@/lib/delivery/mdm/operations'
import { mdmParcelToHistory } from '@/lib/delivery/mdm/shipments'
import { MDM_STATUSES, mdmStatusPhase } from '@/lib/delivery/mdm/states'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { AVAILABLE_DELIVERY_PROVIDER_KEYS, DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import { CARRIER_API_SUMMARIES, DELIVERY_DOCS } from '@/lib/delivery/docs'
import {
  availableActions,
  confirmManualStep,
  createOperation,
  prepareOperation,
  reconcileClaimOperations,
} from '@/lib/delivery/operations'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { refreshClaimParcels } from '@/lib/delivery/parcel-polling'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'

const CREDS   = { apiKey: FAKE_MDM_KEY, storeId: FAKE_MDM_STORE }
const VENDOR  = 'vendorM'
const CLAIM   = 'clm_00000000000000000mdm'
const PHONE   = '0555123456'
const ADDRESS = '12 rue des Oliviers'
let fake: ReturnType<typeof createFakeMdm>

const paths = () => fake.state.requests.map((r) => `${r.method} ${r.url.pathname}`)
const creations = () => paths().filter((p) => /\/(exchange|refund)$|^POST \/api\/v2\/shipping\/parcels$/.test(p))

/** Toutes les requêtes vers la base fixe, `x-api-key`, jamais de clé dans l'URL. */
function expectOnlyMdm() {
  expect(fake.state.requests.length).toBeGreaterThan(0)
  for (const r of fake.state.requests) {
    expect(r.url.origin).toBe(MDM_API_BASE)
    expect(r.headers.get('x-api-key')).toBe(FAKE_MDM_KEY)
    expect(r.url.toString()).not.toContain(FAKE_MDM_KEY)
  }
}

/** Aucun journal ne contient la clé, le nom, un téléphone ou une adresse du client. */
function expectCleanLogs() {
  const logged = JSON.stringify([h.mockLog.info.mock.calls, h.mockLog.warn.mock.calls, h.mockLog.error.mock.calls])
  for (const secret of [FAKE_MDM_KEY, '555123456', '661000000', 'Benali', 'Ahmed', ADDRESS]) {
    expect(logged).not.toContain(secret)
  }
}

function connect(creds = CREDS) {
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'MDM' ? { ok: true, credentials: creds } : { ok: false, reason: 'not_connected' })
}

function push(p: FakeMdmParcel): FakeMdmParcel {
  fake.state.parcels.push(p)
  return p
}

beforeEach(() => {
  vi.clearAllMocks()
  resetMdmLimiter()
  h.db = createFakeDb()
  fake = createFakeMdm()
  vi.stubGlobal('fetch', vi.fn(fake.fetch))
  connect()
  h.mockMarkUnverified.mockResolvedValue(undefined)
  h.mockRateLimit.mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// ── Enregistrement ───────────────────────────────────────────────────────────

describe('enregistrement', () => {
  it('catalogue : MDM Express masqué (mis de côté), logo et documentation gardés', () => {
    expect(DELIVERY_PROVIDERS.MDM).toMatchObject({ label: 'MDM Express', available: false })
    expect(DELIVERY_PROVIDERS.MDM).toMatchObject({ logo: { src: '/logos/carriers/mdm.svg', tight: true } })
    expect(AVAILABLE_DELIVERY_PROVIDER_KEYS).not.toContain('MDM')
    expect(CARRIER_API_SUMMARIES.MDM).toMatchObject({ baseUrl: MDM_API_BASE, tracking: 'polling', docs: ['mdm-api'] })
    expect(DELIVERY_DOCS['mdm-api']).toMatchObject({ file: 'mdm-api.md' })
  })

  it('adaptateur dédié ; capacités, étapes manuelles, pas de webhook', () => {
    expect(DELIVERY_ADAPTERS.MDM).toBe(mdmAdapter)
    expect({ ...mdmAdapter.capabilities }).toEqual({
      verifyShipment: true, exchange: true, refund: true, repairPickup: false,
      resend: true, autoWebhook: false, polling: true,
    })
    expect(mdmAdapter.manualSteps).toEqual({ REPAIR_PICKUP: 'PRODUCT_RECEIVED' })
    expect(mdmAdapter.customerShipsRepairPickup).toBe(true)
    expect(mdmAdapter.parcelManualSteps).toEqual({ EXCHANGE: 'PRODUCT_RECEIVED', REFUND: 'REFUND_PAID' })
    expect(mdmAdapter.noOperationLookup).toBe(true)
    expect(mdmAdapter.webhook).toBeUndefined()
  })

  it('identifiants : clé et ID de boutique STR-… requis', () => {
    expect(MdmCredentialsSchema.parse({ apiKey: ' k ', storeId: ' STR-ABC1 ' })).toEqual({ apiKey: 'k', storeId: 'STR-ABC1' })
    expect(MdmCredentialsSchema.safeParse({ apiKey: '', storeId: 'STR-A' }).success).toBe(false)
    expect(MdmCredentialsSchema.safeParse({ apiKey: 'k', storeId: '' }).success).toBe(false)
    expect(MdmCredentialsSchema.safeParse({ apiKey: 'k', storeId: 'ABC' }).success).toBe(false)
    expect(MdmCredentialsSchema.safeParse({ apiKey: 'k', storeId: 'STR-a/b' }).success).toBe(false)
  })

  it('affichage : clé masquée, boutique en clair', () => {
    const shown = JSON.stringify(mdmAdapter.display(CREDS))
    expect(shown).not.toContain(FAKE_MDM_KEY)
    expect(shown).toContain(FAKE_MDM_STORE)
  })
})

// ── Connexion (POST /api/stores/search) ──────────────────────────────────────

describe('connexion', () => {
  it('boutique algérienne `inactive` mais non désactivée : acceptée, nom de la boutique', async () => {
    expect(await mdmAdapter.verify(CREDS)).toEqual({ ok: true, accountName: 'Boutique Test' })
    expect(paths()).toEqual(['POST /api/stores/search'])
    expect(fake.state.requests[0].body).toEqual({ pagination: { page: 1, perPage: 50 } })
    expectOnlyMdm()
  })

  it('boutique sur une page suivante : pages lues tant que `hasMore`', async () => {
    fake.state.stores = [
      ...Array.from({ length: 50 }, (_, i) => ({ trackingId: `STR-TESTX${i}`, name: `B${i}`, status: 'active', disabled: false, country: { id: 'DZA', name: 'Algérie', code: 'DZ' } })),
      ...fake.state.stores,
    ]
    expect(await mdmAdapter.verify(CREDS)).toEqual({ ok: true, accountName: 'Boutique Test' })
    expect(fake.state.requests.map((r) => (r.body as { pagination: { page: number } }).pagination.page)).toEqual([1, 2])
  })

  it('clé refusée (401) : invalid_key', async () => {
    expect(await mdmAdapter.verify({ ...CREDS, apiKey: 'mauvaise' }))
      .toEqual({ ok: false, reason: 'invalid_key', message: MDM_VERIFY_MESSAGES.invalid_key })
  })

  it('permission manquante (403 NOT_ENOUGH_PERMISSIONS) : message distinct', async () => {
    fake.state.forbidden.add('POST /api/stores/search')
    expect(await mdmAdapter.verify(CREDS))
      .toEqual({ ok: false, reason: 'permission_missing', message: MDM_VERIFY_MESSAGES.permission_missing })
  })

  it('autre 403 : clé refusée', async () => {
    fake.program('POST /api/stores/search', { status: 403, body: mdmError(403, 'AUTH.FORBIDDEN', 'Forbidden') })
    expect(await mdmAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'invalid_key' })
  })

  it('boutique introuvable, hors d’Algérie, désactivée : messages distincts', async () => {
    expect(await mdmAdapter.verify({ ...CREDS, storeId: 'STR-INCONNUE' }))
      .toEqual({ ok: false, reason: 'store_not_found', message: MDM_VERIFY_MESSAGES.store_not_found })
    expect(await mdmAdapter.verify({ ...CREDS, storeId: 'STR-TESTLY01' }))
      .toEqual({ ok: false, reason: 'store_not_dz', message: MDM_VERIFY_MESSAGES.store_not_dz })
    expect(await mdmAdapter.verify({ ...CREDS, storeId: 'STR-TESTOFF1' }))
      .toEqual({ ok: false, reason: 'store_disabled', message: MDM_VERIFY_MESSAGES.store_disabled })
  })

  it('MDM injoignable (5xx, réseau) : unreachable', async () => {
    fake.program('POST /api/stores/search', { status: 502, body: { error: { code: 'BAD_GATEWAY', message: 'down' } } })
    expect(await mdmAdapter.verify(CREDS))
      .toEqual({ ok: false, reason: 'unreachable', message: MDM_VERIFY_MESSAGES.unreachable })
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(await mdmAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unreachable' })
  })

  it('quota (429) : compte bloqué `Retry-After` secondes, aucun nouvel appel', async () => {
    fake.program('POST /api/stores/search', { status: 429, body: {}, headers: { 'retry-after': '30' } })
    expect(await mdmAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'rate_limited' })
    const before = fake.state.requests.length
    expect(await mdmAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'rate_limited' })
    expect(fake.state.requests.length).toBe(before)
  })

  it('réponse 200 illisible : unexpected, jamais un succès', async () => {
    fake.program('POST /api/stores/search', { status: 200, body: { autre: true } })
    expect(await mdmAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unexpected' })
  })

  it('motif d’un refus : `error.message`, sans la clé ; code lu', async () => {
    fake.program('GET /api/v2/shipping/parcels/X1', { status: 400, body: mdmError(400, 'PARCEL.INVALID', `Clé ${FAKE_MDM_KEY} : champ invalide`) })
    const err = await mdmRequest('/api/v2/shipping/parcels/X1', CREDS).catch((e: MdmError) => e) as MdmError
    expect(err).toBeInstanceOf(MdmError)
    expect(err).toMatchObject({ code: 'unexpected', status: 400, apiCode: 'PARCEL.INVALID', refused: true })
    expect(err.detail).not.toContain(FAKE_MDM_KEY)
    expect(err.message).not.toContain(FAKE_MDM_KEY)
  })
})

// ── Vérification du colis d'origine ──────────────────────────────────────────

const verify = (o: { trackingNumber?: string | null; phone?: string | null; productName?: string } = {}) =>
  verifyClaimShipment({
    vendorId: VENDOR, orderId: 'CMD-1', customerPhone: o.phone === undefined ? PHONE : o.phone,
    productSku: null, productName: o.productName ?? 'Nike Air Max 42', trackingNumber: o.trackingNumber, orderDate: null,
  })

describe('vérification', () => {
  it('livré : VERIFIED, date = première livraison, téléphone (+213) = 05… sans signalement', async () => {
    const p = push(mdmParcel({ history: [
      { status: 'preparing', date: '2026-12-01T09:00:00.000Z' },
      { status: 'delivered', date: '2026-12-06T14:00:00.000Z' },
    ] }))
    const res = await verify({ trackingNumber: ` ${p.trackingId} ` })
    expect(res).toMatchObject({
      outcome: 'recorded',
      shipment: {
        provider: 'MDM', externalParcelId: p.trackingId, trackingNumber: p.trackingId, verificationStatus: 'VERIFIED',
        deliveredAt: new Date('2026-12-06T14:00:00Z'), flags: [], matchedProductSku: 'PRD-TEST1',
      },
    })
    expect(paths()).toEqual([`GET /api/v2/shipping/parcels/${p.trackingId}`])
    expectOnlyMdm()
    expectCleanLogs()
  })

  it('téléphone de la réclamation au format +213 ou 05… : même client', async () => {
    const p = push(mdmParcel())
    expect(await verify({ trackingNumber: p.trackingId, phone: '+213 555 12 34 56' })).toMatchObject({ shipment: { flags: [] } })
    expect(await verify({ trackingNumber: p.trackingId, phone: '0555 12 34 56' })).toMatchObject({ shipment: { flags: [] } })
  })

  it('téléphone différent (phone et phone2) : PHONE_MISMATCH ; phone2 = réclamation : aucun', async () => {
    const a = push(mdmParcel({ client: { firstName: 'Ahmed', lastName: 'Benali', phone: '(+213)661000000', phone2: null } }))
    const b = push(mdmParcel({ client: { firstName: 'Ahmed', lastName: 'Benali', phone: '(+213)661000000', phone2: '(+213)555123456' } }))
    expect(await verify({ trackingNumber: a.trackingId })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', flags: ['PHONE_MISMATCH'] } })
    expect(await verify({ trackingNumber: b.trackingId })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', flags: [] } })
    expectCleanLogs()
  })

  it('livré puis remboursement créé (`refunded-partially`) : toujours livré, date de la livraison', async () => {
    const p = push(mdmParcel({ history: [
      { status: 'delivered', date: '2026-12-06T14:00:00.000Z' },
      { status: 'refunded-partially', date: '2026-12-08T10:00:00.000Z' },
    ] }))
    expect(await verify({ trackingNumber: p.trackingId }))
      .toMatchObject({ shipment: { verificationStatus: 'VERIFIED', deliveredAt: new Date('2026-12-06T14:00:00Z') } })
  })

  it('annulation d’un remboursement (nouvelle entrée `delivered`) : la PREMIÈRE livraison reste la date', async () => {
    const p = push(mdmParcel({ history: [
      { status: 'delivered', date: '2026-12-06T14:00:00.000Z' },
      { status: 'refunded-partially', date: '2026-12-08T10:00:00.000Z' },
      { status: 'delivered', date: '2026-12-09T10:00:00.000Z' },
    ] }))
    expect(await verify({ trackingNumber: p.trackingId }))
      .toMatchObject({ shipment: { verificationStatus: 'VERIFIED', deliveredAt: new Date('2026-12-06T14:00:00Z') } })
  })

  it('colis d’une autre boutique du même compte : PARCEL_NOT_FOUND', async () => {
    const p = push(mdmParcel({ store: { trackingId: 'STR-TESTLY01', name: 'Boutique Libye', logoId: null } }))
    expect(await verify({ trackingNumber: p.trackingId })).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND', externalParcelId: null } })
  })

  it('`REF-…` (type refund) comme colis d’origine : refusé (PARCEL_NOT_FOUND)', async () => {
    const origin = push(mdmParcel())
    const ref = push(mdmParcel({ type: 'refund', parentParcelId: origin.trackingId, history: [{ status: 'refund-pending', date: '2026-12-08T10:00:00.000Z' }] }))
    ref.trackingId = 'REF-TEST1'
    expect(await verify({ trackingNumber: 'REF-TEST1' })).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
  })

  it('n° inconnu (404) : PARCEL_NOT_FOUND ; n° mal formé : aucun appel, « non vérifiée »', async () => {
    expect(await verify({ trackingNumber: 'DLV-INCONNU' })).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
    const before = fake.state.requests.length
    expect(await verify({ trackingNumber: '../stores' })).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null } })
    expect(fake.state.requests.length).toBe(before)
  })

  it('tracking absent : « non vérifiée », aucun appel, jamais de REFERENCE_MISMATCH', async () => {
    for (const trackingNumber of [null, undefined, '   ']) {
      expect(await verify({ trackingNumber })).toMatchObject({
        outcome: 'recorded',
        shipment: { provider: 'MDM', verificationStatus: 'UNVERIFIED', externalParcelId: null, flags: [] },
      })
    }
    expect(fake.state.requests).toHaveLength(0)
  })

  it('MDM injoignable ou clé refusée : UNVERIFIED, n° jamais retenu', async () => {
    const p = push(mdmParcel())
    fake.program(`GET /api/v2/shipping/parcels/${p.trackingId}`, { status: 503, body: {} })
    expect(await verify({ trackingNumber: p.trackingId })).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null } })
  })

  it('pas encore livré : PARCEL_NOT_DELIVERED ; en retour : PARCEL_RETURNED', async () => {
    const a = push(mdmParcel({ history: [{ status: 'out-for-delivery', date: '2026-12-06T09:00:00.000Z' }] }))
    const b = push(mdmParcel({ history: [{ status: 'returning', date: '2026-12-06T09:00:00.000Z' }] }))
    expect(await verify({ trackingNumber: a.trackingId })).toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
    expect(await verify({ trackingNumber: b.trackingId })).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
  })

  it('colis à plusieurs produits : produit rapproché par le nom, ID MDM retenu', async () => {
    const p = push(mdmParcel({ products: [
      { trackingId: 'PRD-TESTA', name: 'Casquette rouge', quantity: 1 },
      { trackingId: 'PRD-TESTB', name: 'Nike Air Max 42', quantity: 2 },
    ] }))
    expect(await verify({ trackingNumber: p.trackingId })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', matchedProductSku: 'PRD-TESTB' } })
  })

  it('dates : fuseau explicite respecté, sans fuseau = UTC, illisible = null', () => {
    expect(parseMdmDate('2026-12-06T14:00:00.000Z')).toEqual(new Date('2026-12-06T14:00:00Z'))
    expect(parseMdmDate('2026-12-06T15:00:00+01:00')).toEqual(new Date('2026-12-06T14:00:00Z'))
    expect(parseMdmDate('2026-12-06T14:00:00')).toEqual(new Date('2026-12-06T14:00:00Z'))
    expect(parseMdmDate('06/12/2026')).toBeNull()
    expect(parseMdmDate(null)).toBeNull()
  })
})

// ── États ────────────────────────────────────────────────────────────────────

describe('états', () => {
  const ALL = [
    'out-of-stock', 'preparing', 'received-by-mdm', 'packaged', 'ready-for-dispatch', 'dispatched', 'received',
    'in-transit', 'ready-for-delivery', 'out-for-delivery', 'postponed', 'delivered', 'delivered-partially',
    'delivery-attempt-failed', 'delivery-failed', 'returning', 'return-ready', 'return-received', 'return-grouped',
    'returned', 'refund-pending', 'refund-collected', 'exchange-pending', 'exchange-failed', 'exchange-collected',
    'refunded', 'refunded-partially', 'lost',
  ]

  it('tous les statuts de la liste MDM sont couverts', () => {
    for (const s of ALL) expect(MDM_STATUSES[s], s).toBeDefined()
  })

  it('chaque statut selon le rôle du colis', () => {
    const table = Object.fromEntries(ALL.map((s) => [s, [mdmStatusPhase(s, 'NEW'), mdmStatusPhase(s, 'RETURN')]]))
    expect(table).toEqual({
      'out-of-stock':            ['CREATED', 'CREATED'],
      'preparing':               ['CREATED', 'CREATED'],
      'packaged':                ['CREATED', 'CREATED'],
      'ready-for-dispatch':      ['CREATED', 'CREATED'],
      'received-by-mdm':         ['IN_TRANSIT', 'IN_TRANSIT'],
      'dispatched':              ['IN_TRANSIT', 'IN_TRANSIT'],
      'received':                ['IN_TRANSIT', 'IN_TRANSIT'],
      'in-transit':              ['IN_TRANSIT', 'IN_TRANSIT'],
      'ready-for-delivery':      ['IN_TRANSIT', 'IN_TRANSIT'],
      'out-for-delivery':        ['IN_TRANSIT', 'IN_TRANSIT'],
      'postponed':               ['IN_TRANSIT', 'IN_TRANSIT'],
      'delivery-attempt-failed': ['IN_TRANSIT', 'IN_TRANSIT'],
      'delivery-failed':         ['IN_TRANSIT', 'IN_TRANSIT'],
      'delivered':               ['DELIVERED', 'IN_TRANSIT'],
      'delivered-partially':     ['DELIVERED', 'IN_TRANSIT'],
      'refunded':                ['DELIVERED', 'IN_TRANSIT'],
      'refunded-partially':      ['DELIVERED', 'IN_TRANSIT'],
      'returning':               ['IN_TRANSIT', 'IN_TRANSIT'],
      'return-ready':            ['IN_TRANSIT', 'IN_TRANSIT'],
      'return-received':         ['IN_TRANSIT', 'IN_TRANSIT'],
      'return-grouped':          ['IN_TRANSIT', 'IN_TRANSIT'],
      // NEW : livraison échouée revenue ; RETURN : produit revenu chez le marchand.
      'returned':                ['BACK_TO_VENDOR', 'BACK_TO_VENDOR'],
      'refund-pending':          ['CREATED', 'CREATED'],
      'exchange-pending':        ['CREATED', 'CREATED'],
      'refund-collected':        ['PICKED_UP', 'PICKED_UP'],
      'exchange-collected':      ['PICKED_UP', 'PICKED_UP'],
      'exchange-failed':         ['FAILED', 'FAILED'],
      'lost':                    ['FAILED', 'FAILED'],
    })
  })

  it('aucun statut : CREATED ; inconnu : UNKNOWN ; casse ignorée ; rôle inconnu = lecture RETURN', () => {
    expect(mdmStatusPhase(null)).toBe('CREATED')
    expect(mdmStatusPhase('statut-jamais-vu', 'NEW')).toBe('UNKNOWN')
    expect(mdmStatusPhase('Delivered', 'NEW')).toBe('DELIVERED')
    expect(mdmStatusPhase('delivered')).toBe('IN_TRANSIT')
  })

  it('historique : statut inconnu conservé sans changer l’état ; entrée sans date écartée', () => {
    const parcel = readMdmParcel(mdmParcel({ history: [
      { status: 'preparing', date: '2026-12-15T10:00:00.000Z' },
      { status: 'statut-jamais-vu', date: '2026-12-15T11:00:00.000Z' },
      { status: 'dispatched', date: 'pas une date' },
    ] }))!
    expect(mdmParcelToHistory(parcel).map((e) => [e.rawStatus, !!e.keepState])).toEqual([
      ['preparing', false], ['statut-jamais-vu', true],
    ])
  })

  it('archivé avant la fin : entrée `archived` (FAILED) ; archivé une fois livré : rien ajouté', () => {
    const pending = readMdmParcel(mdmParcel({ archived: true, history: [{ status: 'refund-pending', date: '2026-12-08T10:00:00.000Z' }], updatedAt: '2026-12-09T08:00:00.000Z' }))!
    expect(mdmParcelToHistory(pending).at(-1)).toEqual({ rawStatus: 'archived', isReturn: null, occurredAt: new Date('2026-12-09T08:00:00Z') })
    expect(mdmStatusPhase('archived', 'RETURN')).toBe('FAILED')
    const done = readMdmParcel(mdmParcel({ archived: true }))!
    expect(mdmParcelToHistory(done).map((e) => e.rawStatus)).toEqual(['delivered'])
  })
})

// ── Opérations ───────────────────────────────────────────────────────────────

describe('opérations : de bout en bout avec le code métier commun', () => {
  let original: FakeMdmParcel
  function seed(aiDecision: string, over: Parameters<typeof mdmParcel>[0] = {}, matched: string | null = 'PRD-TEST1') {
    original = push(mdmParcel(over))
    h.db.t.integrations.push({ id: 'intM', vendorId: VENDOR, provider: 'MDM', isActive: true, carrierKey: null })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Benali', customerPhone: PHONE,
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'MDM', externalParcelId: original.trackingId, matchedProductSku: matched, verificationStatus: 'VERIFIED' },
    })
  }
  const claimRow = async () => (await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }))! as never
  const op = (o: Partial<Parameters<typeof createOperation>[0]> & Pick<Parameters<typeof createOperation>[0], 'type'>) =>
    createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, amount: 0, feePayer: 'VENDOR', ...o })

  it('échange : stop desk présélectionné, bureaux actifs de la wilaya et de la société du colis, montant verrouillé', async () => {
    seed('Exchange')
    expect(availableActions(await claimRow(), true)).toEqual(['EXCHANGE'])
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({
      ok: true,
      draft: {
        followUpStep: 'PRODUCT_RECEIVED', amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: false, estimatedFees: null,
        preselectedProductId: 'PRD-TEST1',
        deliveryMode: { value: 'STOP_DESK', desk: null, desks: [{ code: 'OFC-TEST-A' }, { code: 'OFC-TEST-B' }] },
      },
    })
    // Échange à l'identique : aucun choix de produit proposé.
    expect(prep.ok && prep.draft.productChoice).toBeFalsy()
    expect(paths()).toEqual([`GET /api/v2/shipping/parcels/${original.trackingId}`, 'GET /api/v2/shipping/companies/offices'])
    const q = fake.state.requests[1].url.searchParams
    expect([q.get('countryId'), q.get('storeId'), q.get('stateId')]).toEqual(['DZA', FAKE_MDM_STORE, 'STATE-16'])
    expectOnlyMdm()
  })

  it('bureau du colis d’origine dans la liste : présélectionné', async () => {
    seed('Exchange', { isStopDesk: true, stopDeskId: 'OFC-TEST-B' })
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: true, draft: { deliveryMode: { value: 'STOP_DESK', desk: 'OFC-TEST-B' } } })
  })

  it('aucun bureau actif dans la wilaya : domicile', async () => {
    seed('Exchange', { destinationAddress: { cityId: 'CITY-5', stateId: 'STATE-05', stateName: 'Batna', streetAddress: ADDRESS } })
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: true, draft: { deliveryMode: { value: 'HOME', desks: [] } } })
  })

  it('échange en stop desk : corps exact, NEW = deliveryId, RETURN = exchangeId', async () => {
    seed('Exchange')
    const res = await op({ type: 'EXCHANGE', deliveryMode: 'STOP_DESK', stationCode: 'OFC-TEST-A' })
    expect(res).toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.exchanges).toEqual([{
      origin: original.trackingId,
      body: {
        productsToSend:        [{ trackingId: 'PRD-TEST1', quantity: 1 }],
        productsToCollect:     [{ trackingId: 'PRD-TEST1', quantity: 1 }],
        isShippingFree:        true,
        isFulfilledByUs:       true,
        isStopDesk:            true,
        stopDeskId:            'OFC-TEST-A',
        amountToPayToClient:   0,
        amountToPayFromClient: 0,
        notes:                 `Flowmerce FLW-${CLAIM}-ECH (échange)`,
      },
    }])
    const [ret, out] = fake.state.parcels.slice(-2)
    expect(h.db.t.operations).toMatchObject([{ provider: 'MDM', type: 'EXCHANGE', requestStatus: 'CREATED', manualStep: 'PRODUCT_RECEIVED', externalReference: `FLW-${CLAIM}-ECH` }])
    expect(h.db.t.parcels.map((p) => [p.role, p.externalParcelId]).sort()).toEqual([['NEW', out.trackingId], ['RETURN', ret.trackingId]].sort())
    expect(creations()).toHaveLength(1)
    expectOnlyMdm()
    expectCleanLogs()
  })

  it('échange à domicile, colis expédié par la boutique : `isFulfilledByUs` repris, pas de stopDeskId', async () => {
    seed('Exchange', { isFulfilledByUs: false, products: [{ trackingId: 'PRD-TEST1', name: 'Nike Air Max 42', quantity: 3 }] })
    expect(await op({ type: 'EXCHANGE', deliveryMode: 'HOME', quantity: 2 })).toMatchObject({ ok: true })
    const body = fake.state.exchanges[0].body
    expect(body).toMatchObject({ isFulfilledByUs: false, isStopDesk: false, productsToSend: [{ quantity: 2 }], productsToCollect: [{ quantity: 2 }] })
    expect(body).not.toHaveProperty('stopDeskId')
  })

  it('échange : quantité supérieure au colis, montant ≠ 0 ou autre produit du catalogue : refusés, rien créé', async () => {
    seed('Exchange')
    expect(await op({ type: 'EXCHANGE', deliveryMode: 'HOME', quantity: 2 })).toMatchObject({ ok: false, code: 'invalid' })
    expect(await op({ type: 'EXCHANGE', deliveryMode: 'HOME', amount: 500 })).toMatchObject({ ok: false, code: 'invalid' })
    expect(await op({ type: 'EXCHANGE', deliveryMode: 'HOME', catalogProduct: { productId: 'PRD-AUTRE', name: 'Autre', sku: null } as never }))
      .toMatchObject({ ok: false, code: 'invalid' })
    expect(creations()).toHaveLength(0)
    expect(h.db.t.operations).toHaveLength(0)
  })

  it('bureau inactif, d’une autre société ou d’une autre wilaya : refusé par le serveur', async () => {
    seed('Exchange')
    for (const stationCode of ['OFC-TEST-C', 'OFC-TEST-D', 'OFC-TEST-E', 'OFC-INVENTE']) {
      expect(await op({ type: 'EXCHANGE', deliveryMode: 'STOP_DESK', stationCode }), stationCode)
        .toMatchObject({ ok: false, code: 'invalid', error: expect.stringMatching(/bureau/i) })
    }
    expect(await op({ type: 'EXCHANGE', deliveryMode: 'STOP_DESK' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(creations()).toHaveLength(0)
  })

  it('`canExchange: false` relu juste avant : refus, rien créé', async () => {
    seed('Exchange', { flags: { canExchange: false, canRefund: true } })
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: false, error: expect.stringContaining('n’autorise pas') })
    expect(await op({ type: 'EXCHANGE', deliveryMode: 'HOME' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(creations()).toHaveLength(0)
  })

  it('remboursement : corps exact (`amountToRefund: 0`, produit réclamé, quantité 1), RETURN = refundId', async () => {
    seed('Refund', { products: [{ trackingId: 'PRD-TEST1', name: 'Nike Air Max 42', quantity: 2 }] })
    const prep = await prepareOperation(VENDOR, CLAIM, 'REFUND')
    expect(prep).toMatchObject({ ok: true, draft: { followUpStep: 'REFUND_PAID', amounts: { VENDOR: 8900 }, productChoice: true, preselectedProductId: 'PRD-TEST1' } })
    expect(prep.ok && prep.draft.deliveryMode).toBeFalsy()
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: true })
    expect(fake.state.refunds).toEqual([{
      origin: original.trackingId,
      body: { amountToRefund: 0, products: [{ trackingId: 'PRD-TEST1', quantity: 1 }], notes: `Flowmerce FLW-${CLAIM}-RMB (récupération pour remboursement)` },
    }])
    const ref = fake.state.parcels.at(-1)!
    expect(ref.trackingId).toMatch(/^REF-/)
    expect(h.db.t.operations[0]).toMatchObject({ amount: 8900, manualStep: 'REFUND_PAID', requestStatus: 'CREATED' })
    expect(h.db.t.parcels).toMatchObject([{ role: 'RETURN', externalParcelId: ref.trackingId }])
  })

  it('colis à plusieurs produits sans produit certain : le marchand choisit, jamais tout le colis', async () => {
    seed('Refund', { products: [
      { trackingId: 'PRD-TESTA', name: 'Casquette rouge', quantity: 1 },
      { trackingId: 'PRD-TESTB', name: 'Sac à dos', quantity: 1 },
    ] }, null)
    const prep = await prepareOperation(VENDOR, CLAIM, 'REFUND')
    expect(prep).toMatchObject({ ok: true, draft: { productChoice: true, preselectedProductId: null, products: [{ productId: 'PRD-TESTA' }, { productId: 'PRD-TESTB' }] } })
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('Choisissez le produit') })
    expect(await op({ type: 'REFUND', amount: 8900, productId: 'PRD-INCONNU' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(creations()).toHaveLength(0)
    expect(await op({ type: 'REFUND', amount: 8900, productId: 'PRD-TESTB' })).toMatchObject({ ok: true })
    expect(fake.state.refunds[0].body.products).toEqual([{ trackingId: 'PRD-TESTB', quantity: 1 }])
  })

  it('`canRefund: false` : refus', async () => {
    seed('Refund', { flags: { canExchange: true, canRefund: false } })
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('n’autorise pas') })
    expect(creations()).toHaveLength(0)
  })

  it('colis d’origine d’une autre boutique au moment de l’opération : rien créé', async () => {
    seed('Refund', { store: { trackingId: 'STR-TESTLY01', name: 'Boutique Libye', logoId: null } })
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('introuvable') })
    expect(creations()).toHaveLength(0)
  })

  it('réparation, étape 1 : manuelle, aucun appel, le client sera prévenu ; puis renvoi au corps exact', async () => {
    seed('Repair')
    const prep = await prepareOperation(VENDOR, CLAIM, 'REPAIR_PICKUP')
    expect(prep).toMatchObject({ ok: true, draft: { manualStep: 'PRODUCT_RECEIVED', customerShips: true } })
    expect(await op({ type: 'REPAIR_PICKUP' })).toEqual({ ok: true, operationId: expect.any(String), manual: true, notifyCustomer: true })
    expect(fake.state.requests).toHaveLength(0)
    expect(h.db.t.operations).toMatchObject([{ provider: 'MDM', type: 'REPAIR_PICKUP', manualStep: 'PRODUCT_RECEIVED' }])

    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
    expect(availableActions(await claimRow(), true)).toEqual(['REPAIR_RESEND'])

    const resend = await prepareOperation(VENDOR, CLAIM, 'REPAIR_RESEND')
    expect(resend).toMatchObject({
      ok: true,
      draft: { productChoice: true, amountEditable: false, estimatedFees: 600, deliveryMode: { value: 'STOP_DESK', fees: { HOME: 600, STOP_DESK: 400 } } },
    })
    // Calcul des frais : simulation, aucun colis créé.
    expect(creations()).toHaveLength(0)

    expect(await op({ type: 'REPAIR_RESEND', deliveryMode: 'STOP_DESK', stationCode: 'OFC-TEST-B' })).toMatchObject({ ok: true })
    expect(fake.state.created).toEqual([{
      storeId:        FAKE_MDM_STORE,
      destination:    { cityId: FAKE_MDM_CITY, streetAddress: ADDRESS },
      client:         { firstName: 'Ahmed', lastName: 'Benali', phone: '0555123456' },
      products:       [{ trackingId: 'PRD-TEST1', quantity: 1 }],
      productsPrice:  0,
      isShippingFree: true,
      isStopDesk:     true,
      stopDeskId:     'OFC-TEST-B',
      notes:          `Flowmerce FLW-${CLAIM}-REN (renvoi après réparation)`,
    }])
    expect(h.db.t.parcels).toMatchObject([{ role: 'NEW', externalParcelId: fake.state.parcels.at(-1)!.trackingId }])
    expectCleanLogs()
  })

  it('téléphone à la création (HYPOTHÈSE) : (+213)XXXXXXXXX → 0XXXXXXXXX ; invalide → null', () => {
    expect(mdmCreationPhone('(+213)555123456')).toBe('0555123456')
    expect(mdmCreationPhone('+213 661 00 00 00')).toBe('0661000000')
    expect(mdmCreationPhone('00213555123456')).toBe('0555123456')
    expect(mdmCreationPhone('0555123456')).toBe('0555123456')
    expect(mdmCreationPhone('12345')).toBeNull()
    expect(mdmCreationPhone(null)).toBeNull()
  })

  it('délai dépassé à la création : issue inconnue, jamais relancée, vérification sans appel', async () => {
    seed('Exchange')
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(20))
    fake.program(`POST /api/v2/shipping/parcels/${original.trackingId}/exchange`, 'hang')
    const res = await op({ type: 'EXCHANGE', deliveryMode: 'HOME' })
    vi.mocked(AbortSignal.timeout).mockRestore()
    const reference = mdmReference(CLAIM, 'EXCHANGE')
    expect(res).toMatchObject({ ok: false, code: 'uncertain', error: expect.stringContaining('Ne relancez pas') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN', externalReference: reference })
    expect(h.db.t.operations[0].errorMessage).toContain(reference)
    expect(creations()).toHaveLength(1)

    // Nouvelle soumission refusée ; vérification à l'ouverture : aucun appel.
    expect(await op({ type: 'EXCHANGE', deliveryMode: 'HOME' })).toMatchObject({ ok: false })
    const before = fake.state.requests.length
    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([])
    expect(fake.state.requests.length).toBe(before)
    expect(creations()).toHaveLength(1)
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN' })
    expect(availableActions(await claimRow(), true)).toEqual([])
    const view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ uncertain: true, uncertainNote: expect.stringContaining(reference) })
    expectCleanLogs()
  })

  it('5xx ou réponse sans identifiant à la création : issue inconnue, jamais relancée', async () => {
    seed('Refund')
    fake.program(`POST /api/v2/shipping/parcels/${original.trackingId}/refund`, { status: 200, body: { ok: true } })
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false, code: 'uncertain' })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN' })
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false })
    expect(creations()).toHaveLength(1)
  })

  it('refus explicite (400) : FAILED, motif affiché, nouvelle tentative possible', async () => {
    seed('Refund')
    fake.program(`POST /api/v2/shipping/parcels/${original.trackingId}/refund`, { status: 400, body: mdmError(400, 'PARCEL.REFUND.NOT_ALLOWED', 'Refund not allowed') })
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false, error: expect.stringContaining('Refund not allowed') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(availableActions(await claimRow(), true)).toEqual(['REFUND'])
  })

  it('permission manquante à la création : message distinct, FAILED', async () => {
    seed('Refund')
    fake.state.forbidden.add(`POST /api/v2/shipping/parcels/${original.trackingId}/refund`)
    expect(await op({ type: 'REFUND', amount: 8900 })).toMatchObject({ ok: false, error: expect.stringContaining('permission') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(h.mockMarkUnverified).not.toHaveBeenCalled()
  })

  it('suivi : REF archivé sans être récupéré → opération FAILED, jamais « en cours » pour toujours', async () => {
    seed('Refund')
    await op({ type: 'REFUND', amount: 8900 })
    const ref = fake.state.parcels.at(-1)!
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'CREATED' })

    ref.archived = true
    ref.updatedAt = '2026-12-17T10:00:00.000Z'
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ externalParcelId: ref.trackingId, rawStateName: 'archived' }])
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'FAILED' })
  })

  it('suivi : refund-collected = récupéré, returned = revenu ; remboursement terminé au « Remboursement effectué »', async () => {
    seed('Refund')
    await op({ type: 'REFUND', amount: 8900 })
    const ref = fake.state.parcels.at(-1)!
    ref.statusHistory.push(
      { date: '2026-12-17T10:00:00.000Z', createdAt: '2026-12-17T10:00:00.000Z', status: 'refund-collected' },
      { date: '2026-12-17T11:00:00.000Z', createdAt: '2026-12-17T11:00:00.000Z', status: 'statut-jamais-vu' },
    )
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'refund-collected' }])
    expect(h.db.t.parcelEvents.map((e) => e.stateName)).toContain('statut-jamais-vu')

    ref.statusHistory.push({ date: '2026-12-19T10:00:00.000Z', createdAt: '2026-12-19T10:00:00.000Z', status: 'returned' })
    ref.status = 'returned'
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'returned' }])
    expect(h.db.t.operations[0]).toMatchObject({ manualConfirmedAt: null })
    expect((await getClaimLogisticsView(CLAIM, VENDOR)).operations[0]).toMatchObject({ canConfirm: true, manualStep: 'REFUND_PAID' })
    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
    expect((await getClaimLogisticsView(CLAIM, VENDOR)).operations[0]).toMatchObject({ logisticStatus: 'COMPLETED' })
  })

  it('suivi : `returned` sur le colis NEW d’un échange = échec de livraison', async () => {
    seed('Exchange')
    await op({ type: 'EXCHANGE', deliveryMode: 'HOME' })
    const out = fake.state.parcels.at(-1)!
    out.statusHistory.push({ date: '2026-12-19T10:00:00.000Z', createdAt: '2026-12-19T10:00:00.000Z', status: 'returned' })
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'FAILED' })
  })
})
