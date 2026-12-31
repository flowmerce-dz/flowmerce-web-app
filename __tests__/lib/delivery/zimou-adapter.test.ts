// Zimou Express : adaptateur, de bout en bout avec le code métier commun.
// Jamais d'appel réseau : `fetch` est remplacé par le faux serveur Zimou
// (fake-zimou.ts) ; la base est en mémoire (fake-db.ts).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeZimou, zimouPackage, FAKE_ZIMOU_TOKEN, ZIMOU_ORIGIN, type FakeZimouHistory } from './fake-zimou'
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

import { zimouAdapter, ZimouCredentialsSchema } from '@/lib/delivery/zimou/adapter'
import { ZimouError, ZIMOU_BASE_URL } from '@/lib/delivery/zimou/client'
import {
  isZimouReturnStatus,
  isZimouTerminalStatus,
  resolveZimouStatus,
  zimouStatusPhase,
  ZIMOU_STATUSES,
} from '@/lib/delivery/zimou/states'
import { parseZimouDate } from '@/lib/delivery/zimou/dates'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { DELIVERY_PROVIDERS, AVAILABLE_DELIVERY_PROVIDER_KEYS } from '@/lib/delivery/providers'
import { availableActions, confirmManualStep, createOperation, prepareOperation } from '@/lib/delivery/operations'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { computeLogisticStatus } from '@/lib/delivery/logistic-status'
import { DAILY_ACCOUNT_LIMITS, pollAllParcels, refreshClaimParcels, type Clock } from '@/lib/delivery/parcel-polling'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'
import { shipmentStatusLabel } from '@/components/claims/ShipmentBadges'
import { customerLogisticsText } from '@/lib/services/logistics-notification'
import type { OperationInput } from '@/lib/delivery/types'

const CREDS  = { apiToken: FAKE_ZIMOU_TOKEN }
const VENDOR = 'vendorZ'
const CLAIM  = 'clm_00000000000000000zim'
let fake: ReturnType<typeof createFakeZimou>

const paths = () => fake.state.requests.map((r) => `${r.method} ${r.url.pathname}`)

/** Toutes les requêtes sont parties vers https://zimou.express/api/v3/, avec le Bearer. */
function expectOnlyZimou() {
  expect(fake.state.requests.length).toBeGreaterThan(0)
  for (const r of fake.state.requests) {
    expect(r.url.origin).toBe(ZIMOU_ORIGIN)
    expect(r.url.pathname.startsWith('/api/v3/')).toBe(true)
    expect(r.headers.get('authorization')).toBe(`Bearer ${FAKE_ZIMOU_TOKEN}`)
    // Le token ne voyage jamais dans l'URL.
    expect(r.url.toString()).not.toContain(FAKE_ZIMOU_TOKEN)
  }
}

const hist = (status_id: number | null, status_name: string | null, created_at: string): FakeZimouHistory =>
  ({ status_id, status_name, created_at })

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  h.db = createFakeDb()
  fake = createFakeZimou()
  vi.stubGlobal('fetch', vi.fn(fake.fetch))
  // Marchand connecté à Zimou seulement.
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'ZIMOU' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
  h.mockRateLimit.mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// ── Enregistrement ───────────────────────────────────────────────────────────

describe('enregistrement', () => {
  it('catalogue : « Zimou Express », masqué (reporté)', () => {
    expect(DELIVERY_PROVIDERS.ZIMOU).toMatchObject({ label: 'Zimou Express', available: false })
    expect(AVAILABLE_DELIVERY_PROVIDER_KEYS).not.toContain('ZIMOU')
  })

  it('registre : capacités validées, étapes manuelles existantes, pas de webhook', () => {
    expect(DELIVERY_ADAPTERS.ZIMOU).toBe(zimouAdapter)
    expect(ZIMOU_BASE_URL).toBe('https://zimou.express/api/v3/')
    expect({ ...zimouAdapter.capabilities }).toEqual({
      verifyShipment: true, exchange: false, refund: false, repairPickup: false,
      resend: true, autoWebhook: false, polling: true,
    })
    expect(zimouAdapter.manualSteps).toEqual({ REFUND: 'REFUND_PAID', REPAIR_PICKUP: 'PRODUCT_RECEIVED' })
    expect(zimouAdapter.webhook).toBeUndefined()
    // Données client non masquées : rien à exiger ni à saisir.
    expect(zimouAdapter.requiresCustomerPhone).toBeFalsy()
    expect(zimouAdapter.stopdeskOnly).toBeFalsy()
  })

  it('identifiants : un seul token API, masqué à l’affichage', () => {
    expect(ZimouCredentialsSchema.safeParse({ apiToken: '  ' }).success).toBe(false)
    expect(ZimouCredentialsSchema.parse({ apiToken: ` ${FAKE_ZIMOU_TOKEN} ` })).toEqual(CREDS)
    const shown = zimouAdapter.display(CREDS)
    expect(shown).toEqual([{ label: 'Token API', value: `••••••••${FAKE_ZIMOU_TOKEN.slice(-4)}` }])
    expect(JSON.stringify(shown)).not.toContain(FAKE_ZIMOU_TOKEN)
  })
})

// ── Connexion ────────────────────────────────────────────────────────────────

describe('connexion : GET /v3/user', () => {
  it('token accepté : Bearer, Accept JSON, aucun nom de compte inventé', async () => {
    expect(await zimouAdapter.verify(CREDS)).toEqual({ ok: true, accountName: null })
    expect(fake.state.requests).toHaveLength(1)
    const [req] = fake.state.requests
    expect(`${req.method} ${req.url.origin}${req.url.pathname}`).toBe('GET https://zimou.express/api/v3/user')
    expect(req.headers.get('authorization')).toBe(`Bearer ${FAKE_ZIMOU_TOKEN}`)
    expect(req.headers.get('accept')).toBe('application/json')
  })

  it('token refusé (401) ou permission insuffisante (403) : invalid_key', async () => {
    expect(await zimouAdapter.verify({ apiToken: 'faux' })).toEqual({
      ok: false, reason: 'invalid_key', message: 'Token API refusé par Zimou Express',
    })
    fake.respond({ status: 403, body: { message: '' } })
    expect(await zimouAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'invalid_key' })
  })

  it('429 avec Retry-After long : rate_limited, sans nouvelle tentative', async () => {
    fake.respond({ status: 429, headers: { 'Retry-After': '45' }, body: { message: 'Too Many Attempts.' } })
    expect(await zimouAdapter.verify(CREDS)).toEqual({
      ok: false, reason: 'rate_limited', message: 'Quota de requêtes Zimou Express atteint. Réessayez dans une minute.',
    })
    expect(fake.state.requests).toHaveLength(1)
  })

  it('429 avec Retry-After court : une seule nouvelle tentative', async () => {
    fake.respond({ status: 429, headers: { 'Retry-After': '0' }, body: { message: 'Too Many Attempts.' } })
    expect(await zimouAdapter.verify(CREDS)).toEqual({ ok: true, accountName: null })
    expect(fake.state.requests).toHaveLength(2)

    fake.respond({ status: 429, headers: { 'Retry-After': '0' } })
    fake.respond({ status: 429, headers: { 'Retry-After': '0' } })
    expect(await zimouAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'rate_limited' })
    expect(fake.state.requests).toHaveLength(4)
  })

  it('500 ou réseau : unreachable', async () => {
    fake.respond({ status: 500 })
    expect(await zimouAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unreachable' })
    fake.networkError()
    expect(await zimouAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unreachable' })
  })
})

// ── Statuts ──────────────────────────────────────────────────────────────────

describe('statuts : traduction par ID', () => {
  it('table officielle (§5) : chaque ID a une étape', () => {
    // §5 : IDs 1 à 46 et 83, 112-116, 119-121 ; l'ID 9 est traité à part (par nom).
    const ids = [...Array.from({ length: 46 }, (_, i) => i + 1).filter((i) => i !== 9), 83, 112, 113, 114, 115, 116, 119, 120, 121]
    expect(Object.keys(ZIMOU_STATUSES).map(Number).sort((a, b) => a - b)).toEqual(ids)
    expect(resolveZimouStatus(8, 'LIVRÉ')).toEqual({ rawStatus: 'LIVRÉ', isReturn: false })
    expect(zimouStatusPhase('LIVRÉ')).toBe('DELIVERED')
    expect(zimouStatusPhase(resolveZimouStatus(1, null).rawStatus)).toBe('CREATED')
    expect(zimouStatusPhase(resolveZimouStatus(7, null).rawStatus)).toBe('IN_TRANSIT')
    expect(zimouStatusPhase(resolveZimouStatus(20, null).rawStatus)).toBe('BACK_TO_VENDOR')
    expect(zimouStatusPhase(resolveZimouStatus(18, null).rawStatus)).toBe('AWAITING_AT_OFFICE')
    for (const id of [31, 42, 46]) expect(zimouStatusPhase(resolveZimouStatus(id, null).rawStatus)).toBe('FAILED')
  })

  it('l’ID fait foi, pas le nom (sauf ID 9)', () => {
    expect(resolveZimouStatus(8, 'Nom inattendu')).toEqual({ rawStatus: 'LIVRÉ', isReturn: false })
    expect(resolveZimouStatus(22, 'LIVRÉ')).toEqual({ rawStatus: 'REFUSÉ', isReturn: true })
  })

  it('ID 9 : d’après le NOM renvoyé (doc « RETOURNÉ », dashboard « ÉCHEC DE LIVRAISON »)', () => {
    const echec = resolveZimouStatus(9, 'ÉCHEC DE LIVRAISON')
    expect(echec).toEqual({ rawStatus: 'ÉCHEC DE LIVRAISON', isReturn: false })
    expect(zimouStatusPhase(echec.rawStatus)).toBe('IN_TRANSIT')

    const retourne = resolveZimouStatus(9, 'Retourné')
    expect(retourne).toEqual({ rawStatus: 'RETOURNÉ', isReturn: true })
    expect(zimouStatusPhase(retourne.rawStatus)).toBe('IN_TRANSIT')
    expect(isZimouTerminalStatus(retourne.rawStatus)).toBe(false)

    // Nom inconnu : gardé brut, « en cours ».
    const autre = resolveZimouStatus(9, 'Statut neuf')
    expect(autre).toEqual({ rawStatus: 'Statut neuf', isReturn: null })
    expect(zimouStatusPhase(autre.rawStatus)).toBe('UNKNOWN')
  })

  it('statut inconnu : nom brut, UNKNOWN, compté « en cours »', () => {
    const s = resolveZimouStatus(999, 'Nouveau statut Zimou')
    expect(s).toEqual({ rawStatus: 'Nouveau statut Zimou', isReturn: null })
    expect(zimouStatusPhase(s.rawStatus)).toBe('UNKNOWN')
    expect(computeLogisticStatus('ZIMOU', 'REPAIR_RESEND', [{ role: 'NEW', rawStateName: s.rawStatus, isReturn: false }])).toBe('IN_PROGRESS')
    expect(zimouStatusPhase(null)).toBe('CREATED')
  })

  it('noms comparés sans accents ni espaces superflus', () => {
    expect(zimouStatusPhase('livre')).toBe('DELIVERED')
    expect(zimouStatusPhase('Vers wilaya (SAC)')).toBe('IN_TRANSIT')
    expect(isZimouReturnStatus('retournee au vendeur ( sac )')).toBe(true)
  })

  it('terminaux supposés : LIVRÉ, RETOURNEE AU VENDEUR (SAC), … ANNULÉE ; le reste continue d’être suivi', () => {
    const terminal = Object.values(ZIMOU_STATUSES).filter((d) => isZimouTerminalStatus(d.name)).map((d) => d.name)
    expect(terminal.sort()).toEqual(['DROPSHIPS ANNULÉE', 'FRET ANNULÉE', 'LIVRÉ', 'RETOURNEE AU VENDEUR (SAC)', 'WAREHOUSE ANNULÉE'].sort())
  })

  it('dates d’historique sans fuseau : heure d’Alger (supposée)', () => {
    expect(parseZimouDate('2026-12-05 10:30:00')).toEqual(new Date('2026-12-05T09:30:00Z'))
    expect(parseZimouDate('2026-12-05T10:30:00Z')).toEqual(new Date('2026-12-05T10:30:00Z'))
    expect(parseZimouDate('2026-02-30 10:00:00')).toBeNull()
    expect(parseZimouDate('')).toBeNull()
  })
})

// ── Vérification d'une réclamation ───────────────────────────────────────────

describe('vérification du colis d’origine : filter[query] puis order_id exact', () => {
  it('statut actuel LIVRÉ : date de l’entrée LIVRÉ la plus récente de l’historique ; téléphones et produit lus', async () => {
    const pkg = zimouPackage({ order_id: 'CMD-1', client_phone2: '0661000000' })
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = [
      hist(1, 'EN PREPARATION', '2026-11-28 09:00:00'),
      hist(8, 'LIVRÉ', '2026-11-29 15:00:00'),
      hist(8, 'LIVRÉ', '2026-11-30 15:00:00'),
    ]
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({
      status: 'found',
      shipment: {
        externalParcelId: String(pkg.id),
        trackingNumber:   pkg.tracking_code,
        returned:         false,
        delivered:        true,
        deliveredAt:      new Date('2026-11-30T14:00:00Z'),
        products:         [{ productSku: null, productName: 'Nike Air Max 42' }],
        productSkus:      false,
        customerPhones:   ['0555123456', '0661000000'],
      },
    })
    const search = fake.state.requests[0]
    expect(search.url.searchParams.get('filter[query]')).toBe('CMD-1')
    expect(search.url.searchParams.get('page')).toBe('1')
    expect(paths()).toEqual(['GET /api/v3/packages', `GET /api/v3/packages/${pkg.id}/histories`])
    expectOnlyZimou()
  })

  it('statut actuel LIVRÉ, historique en erreur, illisible ou sans LIVRÉ daté : livré, date inconnue', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    const page = { status: 200, body: { data: [pkg], links: { next: null }, meta: { current_page: 1, last_page: 1 } } }
    const deliveredNoDate = {
      status: 'found',
      shipment: { externalParcelId: String(pkg.id), trackingNumber: pkg.tracking_code, delivered: true, returned: false, deliveredAt: null },
    }

    for (const failure of [{ status: 500 }, { status: 429, headers: { 'Retry-After': '60' } }, { status: 200, body: { data: 'pas une liste' } }]) {
      fake.respond(page)
      fake.respond(failure)
      expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject(deliveredNoDate)
    }
    fake.respond(page)
    fake.networkError()
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject(deliveredNoDate)

    fake.state.histories[String(pkg.id)] = [hist(8, 'LIVRÉ', 'date illisible')]
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject(deliveredNoDate)
    fake.state.histories[String(pkg.id)] = []
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject(deliveredNoDate)
  })

  it('historique inclus dans le colis (`histories[]`) : pas de requête de plus', async () => {
    fake.state.packages.push(zimouPackage({ histories: [hist(8, 'LIVRÉ', '2026-11-30 15:00:00')] }))
    const res = await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')
    expect(res).toMatchObject({ status: 'found', shipment: { deliveredAt: new Date('2026-11-30T14:00:00Z') } })
    expect(fake.state.requests).toHaveLength(1)
  })

  it('seuls les colis dont order_id est EXACTEMENT le n° comptent', async () => {
    fake.state.packages.push(zimouPackage({ order_id: 'CMD-10' }), zimouPackage({ order_id: 'XCMD-1' }))
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'not_found' })
    const exact = zimouPackage({ order_id: 'CMD-1' })
    fake.state.packages.push(exact)
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({
      status: 'found', shipment: { externalParcelId: String(exact.id) },
    })
  })

  it('plusieurs colis exacts : multiple', async () => {
    fake.state.packages.push(zimouPackage(), zimouPackage())
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'multiple', count: 2 })
  })

  it('un colis exact, mais des pages non lues : multiple (un autre pourrait s’y trouver)', async () => {
    // 3 pages de 15 lues au plus ; 50 colis voisins → il en reste.
    fake.state.packages.push(zimouPackage({ order_id: 'CMD-1' }))
    for (let i = 0; i < 50; i++) fake.state.packages.push(zimouPackage({ order_id: `CMD-1${i}` }))
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'multiple', count: 1 })
    expect(fake.state.requests.map((r) => r.url.searchParams.get('page'))).toEqual(['1', '2', '3'])
  })

  it('colis exact au-delà des pages lues : not_found (PARCEL_NOT_FOUND, comme « plusieurs »)', async () => {
    for (let i = 0; i < 50; i++) fake.state.packages.push(zimouPackage({ order_id: `CMD-1${i}` }))
    fake.state.packages.push(zimouPackage({ order_id: 'CMD-1' }))
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'not_found' })
    expect(fake.state.requests).toHaveLength(3)
  })

  it('refusé / en retour : returned ; pas encore livré : delivered false', async () => {
    fake.state.packages.push(zimouPackage({ status_id: 22, status_name: 'REFUSÉ' }))
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({
      status: 'found', shipment: { returned: true, delivered: false, deliveredAt: null },
    })
    fake.state.packages[0] = zimouPackage({ status_id: 7, status_name: 'SORTIE EN LIVRAISON' })
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({
      status: 'found', shipment: { returned: false, delivered: false },
    })
  })

  it('livré puis paiement / remboursement (119, 120, 121) : livré d’après l’historique, date du LIVRÉ', async () => {
    for (const [id, name] of [[120, 'Paiement En Cours'], [119, 'Remboursé'], [121, 'En Remboursement']] as const) {
      fake.state.packages.length = 0
      fake.state.requests.length = 0
      const pkg = zimouPackage({ status_id: id, status_name: name })
      fake.state.packages.push(pkg)
      fake.state.histories[String(pkg.id)] = [
        hist(7, 'SORTIE EN LIVRAISON', '2026-11-30 09:00:00'),
        hist(8, 'LIVRÉ', '2026-11-30 15:00:00'),
        hist(id, name, '2026-12-02 10:00:00'),
      ]
      expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({
        status: 'found', shipment: { delivered: true, returned: false, deliveredAt: new Date('2026-11-30T14:00:00Z') },
      })
      expect(paths()).toEqual(['GET /api/v3/packages', `GET /api/v3/packages/${pkg.id}/histories`])
    }
  })

  it('paiement en cours sans LIVRÉ dans l’historique : pas livré', async () => {
    const pkg = zimouPackage({ status_id: 120, status_name: 'Paiement En Cours' })
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = [hist(7, 'SORTIE EN LIVRAISON', '2026-11-30 09:00:00')]
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({
      status: 'found', shipment: { delivered: false, returned: false, deliveredAt: null },
    })
  })

  it('livré puis retour (REFUSÉ, RETOUR…, RETOURNEE…) : retourné, historique non lu', async () => {
    for (const [id, name] of [[22, 'REFUSÉ'], [16, 'RETOUR VERS CENTRE'], [20, 'RETOURNEE AU VENDEUR (SAC)']] as const) {
      fake.state.packages.length = 0
      fake.state.requests.length = 0
      const pkg = zimouPackage({ status_id: id, status_name: name })
      fake.state.packages.push(pkg)
      fake.state.histories[String(pkg.id)] = [hist(8, 'LIVRÉ', '2026-11-30 15:00:00'), hist(id, name, '2026-12-01 10:00:00')]
      expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({
        status: 'found', shipment: { returned: true, delivered: false },
      })
      expect(paths()).toEqual(['GET /api/v3/packages'])
    }
  })

  it('paiement en cours, historique en erreur, illisible ou LIVRÉ sans date : error, colis gardé', async () => {
    const pkg = zimouPackage({ status_id: 120, status_name: 'Paiement En Cours' })
    fake.state.packages.push(pkg)
    const parcel = { externalParcelId: String(pkg.id), trackingNumber: pkg.tracking_code }
    const page = { status: 200, body: { data: [pkg], links: { next: null }, meta: { current_page: 1, last_page: 1 } } }

    fake.respond(page)
    fake.respond({ status: 500 })
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'error', code: 'unreachable', parcel })

    fake.respond(page)
    fake.respond({ status: 429, headers: { 'Retry-After': '60' } })
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'error', code: 'rate_limited', parcel })

    fake.respond(page)
    fake.respond({ status: 200, body: { data: 'pas une liste' } })
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'error', code: 'unexpected', parcel })

    fake.state.histories[String(pkg.id)] = [hist(8, 'LIVRÉ', 'date illisible')]
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'error', code: 'unexpected', parcel })
  })

  it('ID 9 : « RETOURNÉ » → retourné ; « ÉCHEC DE LIVRAISON » → pas livré, pas retourné', async () => {
    fake.state.packages.push(zimouPackage({ status_id: 9, status_name: 'RETOURNÉ' }))
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({ shipment: { returned: true, delivered: false } })
    fake.state.packages[0] = zimouPackage({ status_id: 9, status_name: 'ÉCHEC DE LIVRAISON' })
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({ shipment: { returned: false, delivered: false } })
  })

  it('429, panne ou délai dépassé : error (jamais levé)', async () => {
    fake.respond({ status: 429, headers: { 'Retry-After': '60' } })
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'error', code: 'rate_limited', parcel: null })
    fake.respond({ status: 503 })
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1')).toMatchObject({ status: 'error', code: 'unreachable' })
    fake.hang()
    const signal = AbortSignal.timeout(20)
    expect(await zimouAdapter.findOriginalShipment(CREDS, 'CMD-1', { signal })).toMatchObject({ status: 'error', code: 'timeout' })
  })
})

describe('vérification de bout en bout (claim-verification)', () => {
  const verify = (orderId = 'CMD-1', customerPhone: string | null = '0555123456') =>
    verifyClaimShipment({ vendorId: VENDOR, orderId, customerPhone, productSku: null, productName: 'Nike Air Max 42' })

  it('livré : VERIFIED, téléphone et produit rapprochés', async () => {
    fake.state.packages.push(zimouPackage({ histories: [hist(8, 'LIVRÉ', '2026-11-30 15:00:00')] }))
    const res = await verify()
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { provider: 'ZIMOU', verificationStatus: 'VERIFIED', flags: [], matchedProductName: 'Nike Air Max 42' } })
  })

  it('téléphone différent : signalé, jamais bloquant ; téléphone absent : accepté', async () => {
    fake.state.packages.push(zimouPackage({ histories: [hist(8, 'LIVRÉ', '2026-11-30 15:00:00')] }))
    expect(await verify('CMD-1', '0770999999')).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', flags: ['PHONE_MISMATCH'] } })
    expect(await verify('CMD-1', null)).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'VERIFIED' } })
  })

  it('0 ou plusieurs colis : PARCEL_NOT_FOUND, la réclamation est créée', async () => {
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
    fake.state.packages.push(zimouPackage(), zimouPackage())
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
  })

  it('pas livré, ou retourné : soumission refusée', async () => {
    fake.state.packages.push(zimouPackage({ status_id: 5, status_name: 'CENTRE ( HUB )' }))
    expect(await verify()).toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
    fake.state.packages[0] = zimouPackage({ status_id: 20, status_name: 'RETOURNEE AU VENDEUR (SAC)' })
    expect(await verify()).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
  })

  it('statut LIVRÉ et historique en erreur : VERIFIED, deliveredAt null, réclamation créée normalement', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    fake.respond({ status: 200, body: { data: [pkg], links: { next: null }, meta: { current_page: 1, last_page: 1 } } })
    fake.respond({ status: 503 })
    expect(await verify()).toMatchObject({
      outcome: 'recorded',
      shipment: { verificationStatus: 'VERIFIED', deliveredAt: null, externalParcelId: String(pkg.id), flags: [] },
    })
    expect(h.mockMarkUnverified).not.toHaveBeenCalled()
  })

  it('statut LIVRÉ : VERIFIED avec la date de l’historique (délai de la politique de retour)', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = [hist(8, 'LIVRÉ', '2026-11-30 15:00:00')]
    expect(await verify()).toMatchObject({
      shipment: { verificationStatus: 'VERIFIED', deliveredAt: new Date('2026-11-30T14:00:00Z') },
    })
  })

  it('livré puis « Paiement En Cours » : VERIFIED, date de livraison de l’historique', async () => {
    const pkg = zimouPackage({ status_id: 120, status_name: 'Paiement En Cours' })
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = [hist(8, 'LIVRÉ', '2026-11-30 15:00:00'), hist(120, 'Paiement En Cours', '2026-12-02 10:00:00')]
    expect(await verify()).toMatchObject({
      outcome: 'recorded',
      shipment: { verificationStatus: 'VERIFIED', deliveredAt: new Date('2026-11-30T14:00:00Z'), externalParcelId: String(pkg.id) },
    })
  })

  it('livré puis retour : soumission refusée (PARCEL_RETURNED)', async () => {
    const pkg = zimouPackage({ status_id: 19, status_name: 'RETOUR VERS VENDEUR (SAC)' })
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = [hist(8, 'LIVRÉ', '2026-11-30 15:00:00'), hist(22, 'REFUSÉ', '2026-12-01 10:00:00')]
    expect(await verify()).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
  })

  it('paiement en cours et historique en erreur : UNVERIFIED, la réclamation est créée avec le colis', async () => {
    const pkg = zimouPackage({ status_id: 120, status_name: 'Paiement En Cours' })
    fake.state.packages.push(pkg)
    fake.respond({ status: 200, body: { data: [pkg], links: { next: null }, meta: { current_page: 1, last_page: 1 } } })
    fake.respond({ status: 503 })
    expect(await verify()).toMatchObject({
      outcome: 'recorded',
      shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: String(pkg.id), trackingNumber: pkg.tracking_code, deliveredAt: null },
    })
  })

  it('Zimou injoignable, 429 ou lent : UNVERIFIED, la réclamation est créée', async () => {
    fake.respond({ status: 429, headers: { 'Retry-After': '60' } })
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
    fake.networkError()
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('token refusé : UNVERIFIED et intégration « à reconnecter »', async () => {
    fake.respond({ status: 401, body: { message: 'Unauthenticated.' } })
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, 'ZIMOU')
  })

  it('aucun token ni donnée client dans les journaux', async () => {
    fake.state.packages.push(zimouPackage({ histories: [hist(8, 'LIVRÉ', '2026-11-30 15:00:00')] }))
    await verify()
    const logged = JSON.stringify([h.mockLog.info.mock.calls, h.mockLog.warn.mock.calls, h.mockLog.error.mock.calls])
    for (const secret of [FAKE_ZIMOU_TOKEN, '0555123456', 'Benali', '12 rue des Oliviers']) expect(logged).not.toContain(secret)
  })
})

// ── Opérations (adaptateur) ──────────────────────────────────────────────────

const opInput = (externalParcelId: string, o: Partial<OperationInput> = {}): OperationInput => ({
  externalParcelId, matchedProductSku: null, claimId: CLAIM,
  amount: 0, quantity: 1, productId: null, catalogProduct: null, flowmercePrice: 8900,
  feePayer: 'CUSTOMER', recipient: null, ...o,
})

describe('renvoi après réparation : nouveau POST /v3/packages, price 0, même mode', () => {
  it('domicile : même type de livraison, même adresse, champs API (client_first_name / client_last_name)', async () => {
    const pkg = zimouPackage({ client_phone2: '0661000000' })
    fake.state.packages.push(pkg)
    const body = await zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(pkg.id), { amount: 1200 }))
    expect(body).toEqual({
      type:              'ecommerce',
      name:              'Nike Air Max 42',
      client_first_name: 'Benali',
      client_last_name:  'Ahmed',
      client_phone:      '0555123456',
      client_phone2:     '0661000000',
      address:           '12 rue des Oliviers',
      wilaya:            31,
      commune:           3101,
      delivery_type:     'Express',
      order_id:          `FLW-${CLAIM.toUpperCase()}-REN`,
      // Renvoi : toujours 0, quel que soit le montant saisi.
      price:             0,
      free_delivery:     false,
      can_be_opened:     true,
      observation:       'Flowmerce – réclamation 0000000ZIM (renvoi après réparation)',
      weight:            1500,
    })
    expect(body).not.toHaveProperty('office_id')
    expect(body).not.toHaveProperty('returned_product')
    // Relecture du colis d'origine seulement : rien n'est créé.
    expect(paths()).toEqual([`GET /api/v3/packages/${pkg.id}`])
  })

  it('frais payés par le marchand : free_delivery true', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    expect(await zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(pkg.id), { feePayer: 'VENDOR' })))
      .toMatchObject({ free_delivery: true, price: 0 })
  })

  it('point relais : delivery_type « Point relais » et même office_id', async () => {
    const pkg = zimouPackage({ office_id: 412, delivery_type: 'Point relais', delivery_type_id: 3 })
    fake.state.packages.push(pkg)
    expect(await zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(pkg.id))))
      .toMatchObject({ delivery_type: 'Point relais', office_id: 412, wilaya: 31, commune: 3101 })
  })

  it('formes de réponse non documentées : objets { id, name } et type de livraison par ID', async () => {
    const pkg = zimouPackage({
      wilaya: { id: 16, name: 'Alger' }, wilaya_id: null, commune: { id: 1601, name: 'Alger Centre' }, commune_id: null,
      delivery_type: null, delivery_type_id: 4,
    })
    fake.state.packages.push(pkg)
    expect(await zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(pkg.id))))
      .toMatchObject({ wilaya: 16, commune: 1601, delivery_type: 'Economy Express' })
  })

  it('colis d’origine incomplet ou non e-commerce : refus clair, rien n’est créé', async () => {
    const noType = zimouPackage({ delivery_type: null, delivery_type_id: null })
    const stock  = zimouPackage({ type: 'warehouse', name: 'SKU1:2' })
    const noAddr = zimouPackage({ address: '' })
    fake.state.packages.push(noType, stock, noAddr)
    await expect(zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(noType.id))))
      .rejects.toThrow('Type de livraison du colis d’origine inconnu chez Zimou Express.')
    await expect(zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(stock.id))))
      .rejects.toThrow('pas un colis e-commerce')
    await expect(zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(noAddr.id))))
      .rejects.toThrow('Adresse du colis d’origine inconnue chez Zimou Express.')
    expect(fake.state.requests.every((r) => r.method === 'GET')).toBe(true)
  })

  it('création : nouveau colis suivi par son ID interne, tracking ZIM-… affiché', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    const body    = await zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(pkg.id)))
    const created = await zimouAdapter.createOperation(CREDS, 'REPAIR_RESEND', body)
    const newPkg  = fake.state.packages.at(-1)!
    expect(created).toEqual({
      parcels: [{ role: 'NEW', externalParcelId: String(newPkg.id), trackingNumber: newPkg.tracking_code }],
      deliveryPrice: null, returnPrice: null,
    })
    const post = fake.state.requests.find((r) => r.method === 'POST')!
    expect(post.url.toString()).toBe('https://zimou.express/api/v3/packages')
    expect(post.headers.get('content-type')).toBe('application/json')
    expect(post.body).toEqual(body)
    expectOnlyZimou()
  })

  it('nouvelle tentative après un premier envoi abouti : colis repris, pas de doublon', async () => {
    const pkg  = zimouPackage()
    const ref = `FLW-${CLAIM.toUpperCase()}-REN`
    const done = zimouPackage({ order_id: ref, status_id: 1, status_name: 'EN PREPARATION' })
    fake.state.packages.push(pkg, done)
    const body = await zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(pkg.id)))
    expect(body.order_id).toBe(ref)
    const created = await zimouAdapter.createOperation(CREDS, 'REPAIR_RESEND', body)
    expect(created.parcels).toEqual([{ role: 'NEW', externalParcelId: String(done.id), trackingNumber: done.tracking_code }])
    expect(fake.state.created).toHaveLength(0)
  })

  it('refus 422 : motif de Zimou affiché, sans le token', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    const ref = `FLW-${CLAIM.toUpperCase()}-REN`
    fake.state.createResult[ref] = {
      status: 422, body: { message: 'The given data was invalid.', errors: { commune: ['La commune ne correspond pas à la wilaya.'] } },
    }
    const body = await zimouAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(String(pkg.id)))
    const err  = await zimouAdapter.createOperation(CREDS, 'REPAIR_RESEND', body).catch((e) => e)
    expect(err).toBeInstanceOf(ZimouError)
    expect(zimouAdapter.errorMessage(err, 'create')).toBe(
      'Zimou Express a refusé la demande : The given data was invalid. · La commune ne correspond pas à la wilaya.')
  })

  it('messages d’erreur au nom de Zimou Express', () => {
    const msg = (err: unknown, phase: 'read' | 'create' = 'read') => zimouAdapter.errorMessage(err, phase)
    expect(msg(new ZimouError('unauthorized', 401))).toBe('Token Zimou Express refusé. Reconnectez Zimou Express dans Intégration livraison.')
    expect(msg(new ZimouError('rate_limited', 429))).toBe('Quota de requêtes Zimou Express atteint. Réessayez dans une minute.')
    expect(msg(new ZimouError('unreachable'))).toBe('Zimou Express est injoignable. Réessayez.')
    expect(msg(new ZimouError('timeout'), 'create')).toContain('Statut incertain, vérification en cours.')
    expect(zimouAdapter.messages.credentialsUnreadable).toBe('Le token Zimou Express enregistré ne peut plus être lu. Reconnectez Zimou Express.')
  })

  it('remboursement et récupération : jamais créés chez Zimou (étapes manuelles)', async () => {
    await expect(zimouAdapter.buildOperation(CREDS, 'REFUND', opInput('1'))).rejects.toThrow('n’est pas disponible chez Zimou Express')
    await expect(zimouAdapter.previewOperation(CREDS, 'REPAIR_PICKUP', { externalParcelId: '1', matchedProductSku: null }))
      .rejects.toThrow('n’est pas disponible chez Zimou Express')
    expect(fake.state.requests).toHaveLength(0)
  })
})

describe('échange : désactivé par défaut (ZIMOU_EXCHANGE_ENABLED)', () => {
  const exchangeClaim = { status: 'APPROVED', aiDecision: 'Exchange', shipment: { provider: 'ZIMOU', externalParcelId: '1', verificationStatus: 'VERIFIED' }, deliveryOperations: [] }

  it('désactivé (réglage absent ou autre valeur) : jamais proposé, jamais construit', async () => {
    for (const v of [undefined, '', 'false', '0', 'yes']) {
      if (v === undefined) vi.unstubAllEnvs()
      else vi.stubEnv('ZIMOU_EXCHANGE_ENABLED', v)
      expect(zimouAdapter.capabilities.exchange).toBe(false)
      expect(availableActions(exchangeClaim, true)).toEqual([])
    }
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    await expect(zimouAdapter.previewOperation(CREDS, 'EXCHANGE', { externalParcelId: String(pkg.id), matchedProductSku: null }))
      .rejects.toThrow('L’échange n’est pas encore disponible chez Zimou Express.')
    await expect(zimouAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(String(pkg.id))))
      .rejects.toThrow('L’échange n’est pas encore disponible chez Zimou Express.')
    expect(fake.state.requests).toHaveLength(0)
  })

  it('activé : proposé, colis avec returned_product (ancien produit) et montant encaissé', async () => {
    vi.stubEnv('ZIMOU_EXCHANGE_ENABLED', 'true')
    expect(zimouAdapter.capabilities.exchange).toBe(true)
    expect(availableActions(exchangeClaim, true)).toEqual(['EXCHANGE'])

    const pkg = zimouPackage({ office_id: 412, delivery_type: 'Point relais' })
    fake.state.packages.push(pkg)
    const preview = await zimouAdapter.previewOperation(CREDS, 'EXCHANGE', { externalParcelId: String(pkg.id), matchedProductSku: null })
    expect(preview).toEqual({
      products: [{ productId: String(pkg.id), name: 'Nike Air Max 42', sku: null }],
      preselectedProductId: String(pkg.id),
      estimatedFees: null,
    })
    // Destinataire repris du colis : rien à saisir.
    expect(preview).not.toHaveProperty('recipientRequired')

    const body = await zimouAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(String(pkg.id), { amount: 500.4 }))
    // Référence déterministe par réclamation (FLW-<claimId>-ECH)
    expect(body).toMatchObject({
      order_id: expect.stringMatching(/^FLW-.+-ECH$/), price: 500, returned_product: 'Nike Air Max 42', name: 'Nike Air Max 42',
      delivery_type: 'Point relais', office_id: 412, client_first_name: 'Benali', client_last_name: 'Ahmed',
    })
    vi.stubEnv('ZIMOU_EXCHANGE_ENABLED', '1')
    expect(zimouAdapter.capabilities.exchange).toBe(true)
  })
})

// ── De bout en bout (operations.ts, base en mémoire) ─────────────────────────

describe('de bout en bout', () => {
  let original: ReturnType<typeof zimouPackage>

  function seed(aiDecision: string) {
    original = zimouPackage()
    fake.state.packages.push(original)
    h.db.t.integrations.push({ id: 'intZ', vendorId: VENDOR, provider: 'ZIMOU', isActive: true })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Benali', customerPhone: '0555123456',
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'ZIMOU', externalParcelId: String(original.id), matchedProductSku: null, verificationStatus: 'VERIFIED' },
    })
  }

  it('échange désactivé : aucune action, création refusée sans appel', async () => {
    seed('Exchange')
    expect(await getClaimLogisticsView(CLAIM, VENDOR)).toMatchObject({ providerName: 'Zimou Express' })
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: false })
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' }))
      .toMatchObject({ ok: false, code: 'not_allowed' })
    expect(fake.state.requests).toHaveLength(0)
  })

  it('échange activé : créé chez Zimou, suivi sur le nouveau colis seul', async () => {
    vi.stubEnv('ZIMOU_EXCHANGE_ENABLED', 'true')
    seed('Exchange')
    const draft = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(draft).toMatchObject({ ok: true, draft: { type: 'EXCHANGE' } })
    expect((draft as { draft: object }).draft).not.toHaveProperty('recipient')
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 300, feePayer: 'CUSTOMER' }))
      .toEqual({ ok: true, operationId: expect.any(String) })
    expect(h.db.t.operations).toMatchObject([{ provider: 'ZIMOU', type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'CREATED' }])
    expect(h.db.t.parcels).toMatchObject([{ role: 'NEW', trackingNumber: expect.stringMatching(/^ZIM-/) }])
    expect(fake.state.created).toMatchObject([{ order_id: expect.stringMatching(/^FLW-.+-ECH$/), returned_product: 'Nike Air Max 42', price: 300 }])
    // Colis retour non suivi : livré = échange terminé.
    expect(computeLogisticStatus('ZIMOU', 'EXCHANGE', [{ role: 'NEW', rawStateName: 'LIVRÉ', isReturn: false }])).toBe('COMPLETED')
    expectOnlyZimou()
  })

  it('remboursement : étape manuelle « Remboursement effectué », aucun appel', async () => {
    seed('Refund')
    expect(availableActions({ status: 'APPROVED', aiDecision: 'Refund', shipment: { provider: 'ZIMOU', externalParcelId: '1', verificationStatus: 'VERIFIED' }, deliveryOperations: [] }, true))
      .toEqual(['REFUND'])
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REFUND', amount: 8900, feePayer: 'VENDOR' }))
      .toEqual({ ok: true, operationId: expect.any(String), manual: true })
    expect(h.db.t.operations).toMatchObject([{ type: 'REFUND', manualStep: 'REFUND_PAID' }])
    expect(fake.state.requests).toHaveLength(0)
  })

  it('réparation : produit reçu (manuel), puis renvoi créé chez Zimou', async () => {
    seed('Repair')
    const pickup = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_PICKUP', amount: 0, feePayer: 'VENDOR' })
    expect(pickup).toMatchObject({ ok: true, manual: true })
    expect(h.db.t.operations).toMatchObject([{ type: 'REPAIR_PICKUP', manualStep: 'PRODUCT_RECEIVED' }])
    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: (pickup as { operationId: string }).operationId }))
      .toMatchObject({ ok: true })

    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_RESEND', amount: 0, feePayer: 'VENDOR' }))
      .toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.created).toMatchObject([{ order_id: expect.stringMatching(/^FLW-.+-REN$/), price: 0, free_delivery: true, delivery_type: 'Express' }])
    expect(h.db.t.operations.find((o) => o.type === 'REPAIR_RESEND')).toMatchObject({ provider: 'ZIMOU', requestStatus: 'CREATED' })
  })

  it('refus du transporteur : motif enregistré au nom de Zimou Express', async () => {
    seed('Repair')
    const pickup = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_PICKUP', amount: 0, feePayer: 'VENDOR' })
    await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: (pickup as { operationId: string }).operationId })
    // La référence est maintenant basée sur la réclamation
    const renRef = `FLW-${CLAIM.toUpperCase()}-REN`
    fake.state.createResult[renRef] = { status: 422, body: { message: 'Office fermé.' } }
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_RESEND', amount: 0, feePayer: 'VENDOR' }))
      .toMatchObject({ ok: false, error: 'Zimou Express a refusé la demande : Office fermé.' })
  })
})

// ── Suivi par interrogation ──────────────────────────────────────────────────

describe('suivi : GET /v3/packages/{id}/histories, branché sur le polling', () => {
  function seedResend(id: string, o: { rawStateName?: string | null } = {}) {
    if (!h.db.t.claims.some((c) => c.id === CLAIM)) h.db.t.claims.push({ id: CLAIM, vendorId: VENDOR })
    const now = new Date('2026-12-05T08:00:00Z')
    const opId = `op-${id}`
    h.db.t.operations.push({
      id: opId, claimId: CLAIM, provider: 'ZIMOU', type: 'REPAIR_RESEND', requestStatus: 'CREATED', logisticStatus: 'CREATED',
      manualStep: null, manualConfirmedAt: null, completedAt: null, createdAt: now, updatedAt: now,
    })
    h.db.t.parcels.push({
      id: `pc-${id}`, operationId: opId, role: 'NEW', externalParcelId: id, trackingNumber: `ZIM-${id}`,
      rawStateName: o.rawStateName ?? null, isReturn: false, lastEventAt: null, createdAt: now, updatedAt: now,
    })
    return opId
  }

  it('historique traduit par ID (ID 9 par nom), dates à l’heure d’Alger, entrées illisibles écartées', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = [
      hist(1, 'EN PREPARATION', '2026-12-01 09:00:00'),
      hist(9, 'ÉCHEC DE LIVRAISON', '2026-12-02 11:00:00'),
      hist(9, 'RETOURNÉ', '2026-12-03 11:00:00'),
      hist(777, 'Statut neuf', '2026-12-03 12:00:00'),
      hist(8, 'LIVRÉ', 'pas une date'),
      hist(null, null, '2026-12-03 13:00:00'),
    ]
    expect(await zimouAdapter.fetchParcelHistory!(CREDS, String(pkg.id))).toEqual([
      { rawStatus: 'EN PREPARATION', isReturn: false, occurredAt: new Date('2026-12-01T08:00:00Z') },
      { rawStatus: 'ÉCHEC DE LIVRAISON', isReturn: false, occurredAt: new Date('2026-12-02T10:00:00Z') },
      { rawStatus: 'RETOURNÉ', isReturn: true, occurredAt: new Date('2026-12-03T10:00:00Z') },
      { rawStatus: 'Statut neuf', isReturn: null, occurredAt: new Date('2026-12-03T11:00:00Z') },
    ])
    expect(paths()).toEqual([`GET /api/v3/packages/${pkg.id}/histories`])
    expectOnlyZimou()
  })

  it('historique sur plusieurs pages : toutes lues (paramètre page)', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = Array.from({ length: 20 }, (_, i) =>
      hist(7, 'SORTIE EN LIVRAISON', `2026-12-01 ${String(i).padStart(2, '0')}:00:00`))
    expect(await zimouAdapter.fetchParcelHistory!(CREDS, String(pkg.id))).toHaveLength(20)
    expect(fake.state.requests.map((r) => r.url.searchParams.get('page'))).toEqual(['1', '2'])
  })

  it('statut actuel : GET /v3/packages/{id}', async () => {
    const pkg = zimouPackage({ status_id: 22, status_name: 'REFUSÉ' })
    fake.state.packages.push(pkg)
    expect(await zimouAdapter.fetchParcelStatus!(CREDS, String(pkg.id))).toEqual({ rawStatus: 'REFUSÉ', isReturn: true, updatedAt: null })
  })

  it('ouverture d’une réclamation : livré → renvoi terminé, colis plus interrogé', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    const opId = seedResend(String(pkg.id))
    fake.state.histories[String(pkg.id)] = [
      hist(1, 'EN PREPARATION', '2026-12-05 09:00:00'),
      hist(7, 'SORTIE EN LIVRAISON', '2026-12-06 09:00:00'),
      hist(8, 'LIVRÉ', '2026-12-06 15:00:00'),
    ]
    const summary = await refreshClaimParcels(CLAIM)
    expect(summary).toMatchObject({ polled: 1, newEvents: 3, errors: 0 })
    expect(summary.transitions).toEqual([{ operationId: opId, type: 'REPAIR_RESEND', from: 'CREATED', to: 'COMPLETED' }])
    expect(h.db.t.parcels[0]).toMatchObject({ rawStateName: 'LIVRÉ', lastEventAt: new Date('2026-12-06T14:00:00Z') })

    fake.state.requests.length = 0
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ skipped: 'nothing' })
    expect(fake.state.requests).toHaveLength(0)
  })

  it('colis refusé (retour) : renvoi en échec ; ID 9 « ÉCHEC DE LIVRAISON » seul : reste en cours', async () => {
    const a = zimouPackage()
    fake.state.packages.push(a)
    seedResend(String(a.id))
    fake.state.histories[String(a.id)] = [hist(9, 'ÉCHEC DE LIVRAISON', '2026-12-06 09:00:00')]
    expect((await refreshClaimParcels(CLAIM)).transitions).toMatchObject([{ to: 'IN_PROGRESS' }])

    fake.state.histories[String(a.id)].push(hist(22, 'REFUSÉ', '2026-12-06 10:00:00'))
    expect((await refreshClaimParcels(CLAIM)).transitions).toMatchObject([{ from: 'IN_PROGRESS', to: 'FAILED' }])
  })

  it('statut inconnu : compté « en cours », le suivi continue', async () => {
    const pkg = zimouPackage()
    fake.state.packages.push(pkg)
    seedResend(String(pkg.id))
    fake.state.histories[String(pkg.id)] = [hist(555, 'Nouveau statut', '2026-12-06 09:00:00')]
    expect((await refreshClaimParcels(CLAIM)).transitions).toMatchObject([{ to: 'IN_PROGRESS' }])
    fake.state.requests.length = 0
    await refreshClaimParcels(CLAIM)
    expect(fake.state.requests).toHaveLength(1)
  })

  it('429 : rien ne lève, rien n’est écrit, ce compte s’arrête là', async () => {
    const a = zimouPackage()
    const b = zimouPackage()
    fake.state.packages.push(a, b)
    seedResend(String(a.id))
    seedResend(String(b.id))
    fake.respond({ status: 429, headers: { 'Retry-After': '60' }, body: { message: 'Too Many Attempts.' } })
    const summary = await refreshClaimParcels(CLAIM)
    expect(summary).toMatchObject({ polled: 0, errors: 1, newEvents: 0 })
    expect(fake.state.requests).toHaveLength(1)
    expect(h.db.t.parcelEvents).toHaveLength(0)
    expect(h.mockLog.warn).toHaveBeenCalledWith('delivery.poll_failed', expect.objectContaining({ provider: 'ZIMOU', err: 'rate_limited' }))
  })

  it('passage quotidien : une requête par colis, jamais plus de 60 par minute pour un compte', async () => {
    // Rythme commun par compte : sous le quota Zimou (60/min).
    const perMinute = Math.min(...DAILY_ACCOUNT_LIMITS.map((l) => Math.ceil(l.count * 60_000 / l.windowMs)))
    expect(perMinute).toBeLessThanOrEqual(60)

    for (let i = 0; i < 70; i++) {
      const p = zimouPackage()
      fake.state.packages.push(p)
      seedResend(String(p.id))
      fake.state.histories[String(p.id)] = [hist(7, 'SORTIE EN LIVRAISON', '2026-12-06 09:00:00')]
    }
    let t = 0
    const stamps: number[] = []
    const clock: Clock = { now: () => t, sleep: async (ms) => { t += ms } }
    const realFetch = fake.fetch
    vi.stubGlobal('fetch', vi.fn(async (...args: Parameters<typeof fetch>) => { stamps.push(t); return realFetch(...args) }))

    const summary = await pollAllParcels({ clock, budgetMs: 10 * 60_000 })
    expect(summary).toMatchObject({ polled: 70, errors: 0 })
    expect(stamps).toHaveLength(70)
    for (const s of stamps) expect(stamps.filter((x) => x > s - 60_000 && x <= s).length).toBeLessThanOrEqual(60)
    expectOnlyZimou()
  })
})

// ── Textes affichés ──────────────────────────────────────────────────────────

describe('textes : « Zimou Express »', () => {
  it('badge de vérification', () => {
    expect(shipmentStatusLabel('VERIFIED', 'ZIMOU')).toBe('Vérifiée Zimou Express')
  })

  it('notification client : nom du catalogue, livraison selon le colis d’origine', () => {
    const ctx = { carrier: DELIVERY_PROVIDERS.ZIMOU.label, stopdesk: !!DELIVERY_ADAPTERS.ZIMOU.stopdeskOnly }
    const text = customerLogisticsText('REPAIR_RESEND', 'created', 0, ctx).lines.join(' ')
    expect(text).toContain('Zimou Express')
    expect(text).not.toContain('point relais')
  })
})

// ── Portail de retour sans compte ────────────────────────────────────────────

describe('portail de retour sans compte : filter[tracking_code] puis tracking_code exact', () => {
  const find = (t: string) => zimouAdapter.findShipmentByTracking!(CREDS, t)

  it('colis livré : produit, téléphones, n° de commande ; casse ignorée', async () => {
    const pkg = zimouPackage({ order_id: 'CMD-77', client_phone2: '0661000000' })
    fake.state.packages.push(pkg)
    fake.state.histories[String(pkg.id)] = [hist(8, 'LIVRÉ', '2026-11-30 15:00:00')]
    expect(await find(pkg.tracking_code.toLowerCase())).toEqual({
      status: 'found',
      shipment: {
        externalParcelId: String(pkg.id),
        trackingNumber:   pkg.tracking_code,
        returned:         false,
        delivered:        true,
        deliveredAt:      new Date('2026-11-30T14:00:00Z'),
        products:         [{ productSku: null, productName: 'Nike Air Max 42' }],
        productSkus:      false,
        customerPhones:   ['0555123456', '0661000000'],
        orderReference:   'CMD-77',
      },
    })
    expect(fake.state.requests[0].url.searchParams.get('filter[tracking_code]')).toBe(pkg.tracking_code.toLowerCase())
    expectOnlyZimou()
  })

  it('n° inconnu → not_found', async () => {
    fake.state.packages.push(zimouPackage())
    expect(await find('ZIM-INCONNU')).toEqual({ status: 'not_found' })
  })

  it('correspondance partielle seulement (ZIM-1 contre ZIM-10…) : pas retenue', async () => {
    fake.state.packages.push(zimouPackage({ tracking_code: 'ZIM-10' }), zimouPackage({ tracking_code: 'ZIM-11' }))
    expect(await find('ZIM-1')).toEqual({ status: 'not_found' })
  })

  it('aucun exact mais pages non lues : erreur, rien n’est conclu', async () => {
    for (let i = 0; i < 50; i++) fake.state.packages.push(zimouPackage({ tracking_code: `ZIM-2${String(i).padStart(3, '0')}` }))
    expect(await find('ZIM-2')).toMatchObject({ status: 'error' })
  })

  it('colis en retour : trouvé, returned ; pas encore livré : delivered false', async () => {
    const back = zimouPackage({ status_id: 16, status_name: 'RETOUR VERS CENTRE' })
    const transit = zimouPackage({ status_id: 1, status_name: 'EN PREPARATION' })
    fake.state.packages.push(back, transit)
    expect(await find(back.tracking_code)).toMatchObject({ status: 'found', shipment: { returned: true, delivered: false } })
    expect(await find(transit.tracking_code)).toMatchObject({ status: 'found', shipment: { returned: false, delivered: false } })
  })

  it('Zimou injoignable → error, ne lève pas', async () => {
    fake.networkError()
    expect(await find('ZIM-1001')).toMatchObject({ status: 'error', code: 'unreachable' })
  })
})
