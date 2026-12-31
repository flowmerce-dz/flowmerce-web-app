// Ecotrack : adaptateur unique paramétré par la société, de bout en bout avec
// le code métier commun. Jamais d'appel réseau : `fetch` est remplacé par le
// faux serveur Ecotrack multi-hôtes (fake-ecotrack.ts) ; la base est en
// mémoire (fake-db.ts).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeEcotrack, ecotrackOrder, FAKE_ECOTRACK_TOKEN, type FakeActivity } from './fake-ecotrack'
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

import { ecotrackAdapter, createEcotrackAdapter, EcotrackCredentialsSchema, ECOTRACK_PENDING_VALIDATION_LABEL } from '@/lib/delivery/ecotrack/adapter'
import { EcotrackError, readOrderStatusRecord, readTokenCheck, readTrackingsInfo, resolveEcotrackUrl, stopDeskOfStatusRecord } from '@/lib/delivery/ecotrack/client'
import {
  ecotrackApiBaseUrl,
  ecotrackCompany,
  ECOTRACK_COMPANIES,
  selectableEcotrackCompanies,
} from '@/lib/delivery/ecotrack/companies'
import { createEcotrackLimiter, EcotrackQuotaError, resetEcotrackLimiter, type LimiterClock } from '@/lib/delivery/ecotrack/rate-limit'
import {
  ecotrackStatusPhase,
  ECOTRACK_ACTIVITIES,
  ECOTRACK_STATUSES,
  ECOTRACK_TERMINAL_STATUSES,
  isEcotrackDeliveredStatus,
  isEcotrackReturnStatus,
  isEcotrackTerminalStatus,
} from '@/lib/delivery/ecotrack/states'
import { parseEcotrackActivityDate, parseEcotrackDate } from '@/lib/delivery/ecotrack/dates'
import { ECOTRACK_SEARCH_MAX_PAGES, ecotrackSearchRange } from '@/lib/delivery/ecotrack/shipments'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { AVAILABLE_DELIVERY_PROVIDER_KEYS, DELIVERY_PROVIDERS, deliveryCarrierLabel } from '@/lib/delivery/providers'
import { availableActions, confirmManualStep, createOperation, prepareOperation, reconcileClaimOperations } from '@/lib/delivery/operations'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { computeLogisticStatus, withManualStep } from '@/lib/delivery/logistic-status'
import { pollAllParcels, refreshClaimParcels, type Clock } from '@/lib/delivery/parcel-polling'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'
import { shipmentStatusLabel } from '@/components/claims/ShipmentBadges'
import { customerLogisticsText } from '@/lib/services/logistics-notification'
import { customerLogisticsMessage } from '@/lib/telegram/messages'
import type { OperationInput } from '@/lib/delivery/types'

const ANDERSON  = 'anderson-ecommerce.ecotrack.dz'
const DHD       = 'platform.dhd-dz.com'
const DHD_TOKEN = 'dhd_token_' + 'd'.repeat(40)
const CREDS     = { company: 'anderson', apiToken: FAKE_ECOTRACK_TOKEN, selfValidate: false }
const SELF      = { ...CREDS, selfValidate: true }
const VENDOR    = 'vendorE'
const CLAIM     = 'clm_0000000000000000ecot'
let fake: ReturnType<typeof createFakeEcotrack>

const paths = () => fake.state.requests.map((r) => `${r.method} ${r.url.pathname}`)

/** Toutes les requêtes vers https://<hôte>/api/v1/, Bearer de cet hôte, token jamais dans l'URL (sauf validate/token). */
function expectOnlyHost(host: string, token = FAKE_ECOTRACK_TOKEN) {
  expect(fake.state.requests.length).toBeGreaterThan(0)
  for (const r of fake.state.requests) {
    expect(r.url.origin).toBe(`https://${host}`)
    expect(r.url.pathname.startsWith('/api/v1/')).toBe(true)
    expect(r.headers.get('authorization')).toBe(`Bearer ${token}`)
    if (r.url.pathname !== '/api/v1/validate/token') expect(r.url.toString()).not.toContain(token)
  }
}

const act = (status: string, date: string, time = '10:00'): FakeActivity => ({ date, time, status })

const opInput = (tracking: string, o: Partial<OperationInput> = {}): OperationInput => ({
  externalParcelId: tracking, matchedProductSku: null, claimId: CLAIM, amount: 0, quantity: 1,
  productId: null, catalogProduct: null, flowmercePrice: null, feePayer: 'VENDOR', recipient: null, ...o,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  resetEcotrackLimiter()
  h.db = createFakeDb()
  fake = createFakeEcotrack({ [ANDERSON]: FAKE_ECOTRACK_TOKEN, [DHD]: DHD_TOKEN })
  vi.stubGlobal('fetch', vi.fn(fake.fetch))
  // Marchand connecté à Ecotrack (Anderson Delivery) seulement.
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'ECOTRACK' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
  h.mockRateLimit.mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// ── Enregistrement et liste des sociétés ─────────────────────────────────────

describe('enregistrement', () => {
  it('catalogue : carte « Livraison Ecotrack », proposée au marchand', () => {
    expect(DELIVERY_PROVIDERS.ECOTRACK).toMatchObject({ label: 'Livraison Ecotrack', available: true })
    expect(AVAILABLE_DELIVERY_PROVIDER_KEYS).toContain('ECOTRACK')
  })

  it('registre : un seul adaptateur, capacités, remboursement = colis + étape manuelle', () => {
    expect(DELIVERY_ADAPTERS.ECOTRACK).toBe(ecotrackAdapter)
    expect({ ...ecotrackAdapter.capabilities }).toEqual({
      verifyShipment: true, exchange: true, refund: true, repairPickup: true,
      resend: true, autoWebhook: false, polling: true,
    })
    expect(ecotrackAdapter.manualSteps).toBeUndefined()
    expect(ecotrackAdapter.parcelManualSteps).toEqual({ REFUND: 'REFUND_PAID' })
    expect(ecotrackAdapter.webhook).toBeUndefined()
    expect(ecotrackAdapter.historyBatchSize).toBe(100)
    expect(ecotrackAdapter.requiresCustomerPhone).toBeFalsy()
    expect(ecotrackAdapter.stopdeskOnly).toBeFalsy()
  })

  it('liste : 20 sociétés + DEMO, clés uniques, hôtes nus, API https://<hôte>/api/v1/', () => {
    expect(ECOTRACK_COMPANIES).toHaveLength(21)
    expect(new Set(ECOTRACK_COMPANIES.map((c) => c.key)).size).toBe(21)
    for (const c of ECOTRACK_COMPANIES) expect(c.host).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/)
    expect(ecotrackCompany('anderson')).toMatchObject({ name: 'Anderson Delivery', host: ANDERSON })
    expect(ecotrackCompany('dhd')).toMatchObject({ name: 'DHD', host: DHD })
    expect(ecotrackApiBaseUrl(ecotrackCompany('worldexpress')!)).toBe('https://world-express.ecotrack.dz/api/v1/')
    expect(ecotrackCompany('inconnue')).toBeUndefined()
  })

  it('DEMO (mono2.ecotrack.dz) visible hors production seulement', () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    expect(selectableEcotrackCompanies().map((c) => c.key)).toContain('ecotrack_demo')
    vi.stubEnv('VERCEL_ENV', 'production')
    expect(selectableEcotrackCompanies().map((c) => c.key)).not.toContain('ecotrack_demo')
    expect(selectableEcotrackCompanies()).toHaveLength(20)
    vi.stubEnv('VERCEL_ENV', '')
    vi.stubEnv('NODE_ENV', 'production')
    expect(selectableEcotrackCompanies().map((c) => c.key)).not.toContain('ecotrack_demo')
  })

  it('nom affiché : celui de la société choisie, jamais « Ecotrack »', () => {
    expect(deliveryCarrierLabel('ECOTRACK', 'anderson')).toBe('Anderson Delivery')
    expect(deliveryCarrierLabel('ECOTRACK', 'worldexpress')).toBe('WorldExpress')
    expect(deliveryCarrierLabel('YALIDINE', 'anderson')).toBe('Yalidine')
    expect(shipmentStatusLabel('VERIFIED', 'ECOTRACK', 'Anderson Delivery')).toBe('Vérifiée Anderson Delivery')
  })
})

// ── Identifiants : la société vient de la liste, jamais une URL ──────────────

describe('identifiants', () => {
  it('société de la liste + token ; case « je valide moi-même » décochée par défaut', () => {
    expect(EcotrackCredentialsSchema.parse({ company: 'anderson', apiToken: ` ${FAKE_ECOTRACK_TOKEN} ` }))
      .toEqual(CREDS)
    expect(EcotrackCredentialsSchema.parse({ company: 'anderson', apiToken: 't', selfValidate: 'on' }).selfValidate).toBe(true)
    expect(EcotrackCredentialsSchema.parse({ company: 'anderson', apiToken: 't', selfValidate: true }).selfValidate).toBe(true)
    expect(EcotrackCredentialsSchema.parse({ company: 'anderson', apiToken: 't', selfValidate: false }).selfValidate).toBe(false)
  })

  it('société absente, inconnue, ou saisie comme URL / hôte : refusée', () => {
    for (const company of [undefined, '', 'inconnue', ANDERSON, `https://${ANDERSON}`, 'https://evil.example/api/v1']) {
      expect(EcotrackCredentialsSchema.safeParse({ company, apiToken: 't' }).success).toBe(false)
    }
    expect(EcotrackCredentialsSchema.safeParse({ company: 'anderson', apiToken: '  ' }).success).toBe(false)
  })

  it('DEMO refusée en production', () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    expect(EcotrackCredentialsSchema.safeParse({ company: 'ecotrack_demo', apiToken: 't' }).success).toBe(false)
    vi.stubEnv('VERCEL_ENV', 'development')
    expect(EcotrackCredentialsSchema.safeParse({ company: 'ecotrack_demo', apiToken: 't' }).success).toBe(true)
  })

  it('hôte jamais pris des identifiants : champs url / host / baseUrl ignorés', async () => {
    const parsed = EcotrackCredentialsSchema.parse({
      company: 'anderson', apiToken: FAKE_ECOTRACK_TOKEN,
      host: 'evil.example', url: 'https://evil.example/api/v1/', baseUrl: 'https://evil.example/',
    })
    expect(parsed).toEqual(CREDS)
    // Même passés directement à l'adaptateur, ces champs ne sont jamais lus.
    const tainted = { ...CREDS, host: 'evil.example', baseUrl: 'https://evil.example/' } as typeof CREDS
    expect(await ecotrackAdapter.verify(tainted)).toEqual({ ok: true, accountName: null })
    expectOnlyHost(ANDERSON)
    expect(JSON.stringify(fake.state.requests.map((r) => r.url.toString()))).not.toContain('evil')
  })

  it('URL résolue toujours sous https://<hôte de la liste>/api/v1/', () => {
    const company = ecotrackCompany('anderson')!
    expect(resolveEcotrackUrl(company, 'get/orders')?.toString()).toBe('https://anderson-ecommerce.ecotrack.dz/api/v1/get/orders')
    expect(resolveEcotrackUrl(company, 'https://evil.example/api/v1/get/orders')).toBeNull()
    // Chemin « //hôte » : relu comme un chemin relatif, jamais comme un autre hôte.
    expect(resolveEcotrackUrl(company, '//evil.example/x')?.host).toBe(ANDERSON)
    expect(resolveEcotrackUrl(company, '../../admin')).toBeNull()
  })

  it('affichage : société et hôte, token masqué, mode de validation', () => {
    const shown = ecotrackAdapter.display(SELF)
    expect(shown).toEqual([
      { label: 'Société',    value: 'Anderson Delivery (anderson-ecommerce.ecotrack.dz)' },
      { label: 'Token API',  value: `••••••••${FAKE_ECOTRACK_TOKEN.slice(-4)}` },
      { label: 'Validation', value: 'Par vous, dans Ecotrack' },
    ])
    expect(JSON.stringify(shown)).not.toContain(FAKE_ECOTRACK_TOKEN)
    expect(ecotrackAdapter.carrierKey!(CREDS)).toBe('anderson')
  })
})

// ── Connexion : GET validate/token sur l'hôte de la société choisie ──────────

describe('connexion : GET /api/v1/validate/token', () => {
  it('VALID_TOKEN : accepté, sur l’hôte de la société, Bearer + api_token documenté', async () => {
    expect(await ecotrackAdapter.verify(CREDS)).toEqual({ ok: true, accountName: null })
    expect(fake.state.requests).toHaveLength(1)
    const [req] = fake.state.requests
    expect(`${req.method} ${req.url.origin}${req.url.pathname}`).toBe('GET https://anderson-ecommerce.ecotrack.dz/api/v1/validate/token')
    expect(req.url.searchParams.get('api_token')).toBe(FAKE_ECOTRACK_TOKEN)
    expect(req.headers.get('authorization')).toBe(`Bearer ${FAKE_ECOTRACK_TOKEN}`)
    expect(req.headers.get('accept')).toBe('application/json')
  })

  it('choix de société : DHD appelle platform.dhd-dz.com ; le token d’Anderson y est refusé', async () => {
    expect(await ecotrackAdapter.verify({ ...CREDS, company: 'dhd', apiToken: DHD_TOKEN })).toEqual({ ok: true, accountName: null })
    expect(fake.state.requests[0].url.host).toBe(DHD)
    expect(await ecotrackAdapter.verify({ ...CREDS, company: 'dhd' })).toEqual({
      ok: false, reason: 'invalid_key', message: 'Token API refusé par DHD. Vérifiez la société choisie et le token.',
    })
    expect(fake.state.requests.map((r) => r.url.host)).toEqual([DHD, DHD])
  })

  it('INVALID_TOKEN, TOKEN_NOT_ALLOWED, 401 : refus au nom de la société', async () => {
    expect(await ecotrackAdapter.verify({ ...CREDS, apiToken: 'faux' })).toMatchObject({ ok: false, reason: 'invalid_key' })
    fake.state.tokenCheck[ANDERSON] = { message: 'TOKEN_NOT_ALLOWED' }
    expect(await ecotrackAdapter.verify(CREDS)).toEqual({
      ok: false, reason: 'not_allowed', message: 'Ce token n’a pas accès à l’API Anderson Delivery (« API STANDARD » non activée ?).',
    })
    delete fake.state.tokenCheck[ANDERSON]
    fake.respond({ status: 401, body: { message: 'Unauthenticated.' } })
    expect(await ecotrackAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'invalid_key' })
  })

  it('réponse sans valeur reconnue ou ambiguë : inattendue, jamais acceptée', async () => {
    expect(readTokenCheck('VALID_TOKEN')).toBe('VALID_TOKEN')
    expect(readTokenCheck({ status: 'VALID_TOKEN' })).toBe('VALID_TOKEN')
    expect(readTokenCheck({ a: 'VALID_TOKEN', b: 'INVALID_TOKEN' })).toBeNull()
    fake.state.tokenCheck[ANDERSON] = { ok: true }
    expect(await ecotrackAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unexpected' })
  })

  it('404 (JSON ou HTML) : API introuvable à notre adresse, support Flowmerce, jamais « Réessayez »', async () => {
    for (const body of [{ message: '' }, '<html>Not Found</html>']) {
      fake.respond({ status: 404, body })
      expect(await ecotrackAdapter.verify(CREDS)).toEqual({
        ok: false, reason: 'api_not_found',
        message: 'L’API Anderson Delivery est introuvable à l’adresse connue de Flowmerce. Contactez le support Flowmerce.',
      })
    }
  })

  it('injoignable, 5xx, lent : unreachable', async () => {
    fake.networkError()
    expect(await ecotrackAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unreachable', message: 'Anderson Delivery injoignable, réessayez' })
    fake.respond({ status: 503 })
    expect(await ecotrackAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unreachable' })
  })
})

// ── Erreurs métier en HTTP 200, 429 et quotas ────────────────────────────────

describe('erreurs : success:false en HTTP 200, 429, quotas 50/min', () => {
  it('success:false en HTTP 200 : jamais tenu pour un succès, code métier et motif gardés', async () => {
    const order = ecotrackOrder()
    fake.state.orders.push(order)
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = { status: 200, body: { success: false, error: 10002, message: 'Pas de livraison pour la wilaya sélectionnée' } }
    const body = await ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(order.tracking))
    const err  = await ecotrackAdapter.createOperation(CREDS, 'EXCHANGE', body).catch((e) => e)
    expect(err).toBeInstanceOf(EcotrackError)
    expect(err).toMatchObject({ code: 'unexpected', status: 200, apiCode: 10002 })
    expect(ecotrackAdapter.errorMessage(err, 'create')).toBe(
      'Anderson Delivery a refusé la demande : Pas de livraison pour la wilaya sélectionnée')
    expect(fake.state.validated).toHaveLength(0)
  })

  it('success:false sans message : libellé documenté du code', async () => {
    fake.respond({ status: 200, body: { success: false, error: 10001 } })
    const err = await ecotrackAdapter.fetchParcelHistory!(CREDS, 'ECQ1').catch((e) => e)
    expect(err).toMatchObject({ apiCode: 10001, detail: 'Commande non modifiable' })
  })

  it('422 : motif par champ affiché, sans le token', async () => {
    const order = ecotrackOrder()
    fake.state.orders.push(order)
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = {
      status: 422, body: { message: 'The given data was invalid.', errors: { telephone: [`Téléphone invalide ${FAKE_ECOTRACK_TOKEN}`] } },
    }
    const body = await ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(order.tracking))
    const err  = await ecotrackAdapter.createOperation(CREDS, 'EXCHANGE', body).catch((e) => e)
    const msg  = ecotrackAdapter.errorMessage(err, 'create')
    expect(msg).toBe('Anderson Delivery a refusé la demande : The given data was invalid. · Téléphone invalide ••••')
    expect(msg).not.toContain(FAKE_ECOTRACK_TOKEN)
  })

  it('429 avec Retry-After court : une seule nouvelle tentative', async () => {
    vi.useFakeTimers()
    try {
      fake.respond({ status: 429, headers: { 'Retry-After': '1' }, body: { message: 'Too Many Attempts.' } })
      const p = ecotrackAdapter.verify(CREDS)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await p).toEqual({ ok: true, accountName: null })
      expect(fake.state.requests).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('429 avec Retry-After long : rate_limited, sans nouvelle tentative ; le compte reste bloqué', async () => {
    fake.respond({ status: 429, headers: { 'Retry-After': '60' }, body: { message: 'Too Many Attempts.' } })
    expect(await ecotrackAdapter.verify(CREDS)).toEqual({
      ok: false, reason: 'rate_limited', message: 'Quota de requêtes Anderson Delivery atteint. Réessayez dans une minute.',
    })
    expect(fake.state.requests).toHaveLength(1)
    // Pendant le blocage : aucune requête ne part pour ce compte…
    expect(await ecotrackAdapter.verify(CREDS)).toMatchObject({ reason: 'rate_limited' })
    expect(fake.state.requests).toHaveLength(1)
    // … mais un autre compte (autre société) n'est pas touché.
    expect(await ecotrackAdapter.verify({ ...CREDS, company: 'dhd', apiToken: DHD_TOKEN })).toMatchObject({ ok: true })
  })

  it('limiteur : 50 par minute et par compte ; au-delà, attente ou refus immédiat', async () => {
    let t = 0
    const clock: LimiterClock = { now: () => t, sleep: async (ms) => { t += ms } }
    const limiter = createEcotrackLimiter(undefined, clock)
    for (let i = 0; i < 50; i++) await limiter.acquire('A')
    expect(limiter.remaining('A')).toBe(0)
    expect(limiter.remaining('B')).toBe(50)
    // 51e requête : la place se libère dans 60 s, au-delà de l'attente admise.
    await expect(limiter.acquire('A')).rejects.toBeInstanceOf(EcotrackQuotaError)
    // Avec une attente admise suffisante : elle part une minute après la 1re.
    await limiter.acquire('A', { maxWaitMs: 120_000 })
    expect(t).toBe(60_000)
    // 1 500 par heure.
    const hourly = createEcotrackLimiter(undefined, clock)
    t = 0
    for (let i = 0; i < 1_500; i++) { await hourly.acquire('H', { maxWaitMs: 3_600_000 }) }
    expect(t).toBeLessThan(3_600_000)
    await expect(hourly.acquire('H', { maxWaitMs: 60_000 })).rejects.toBeInstanceOf(EcotrackQuotaError)
  })
})

// ── Statuts ──────────────────────────────────────────────────────────────────

describe('statuts : traduction vers ParcelPhase', () => {
  it('valeurs de `status` documentées : toutes traduites', () => {
    const expected: Record<string, string> = {
      prete_a_expedier: 'CREATED', en_ramassage: 'IN_TRANSIT', en_preparation_stock: 'IN_TRANSIT', vers_hub: 'IN_TRANSIT',
      en_hub: 'IN_TRANSIT', vers_wilaya: 'IN_TRANSIT', en_preparation: 'IN_TRANSIT', en_livraison: 'IN_TRANSIT',
      suspendu: 'IN_TRANSIT', livre_non_encaisse: 'DELIVERED', encaisse_non_paye: 'DELIVERED', paiements_prets: 'DELIVERED',
      paye_et_archive: 'DELIVERED', retour_chez_livreur: 'IN_TRANSIT', retour_transit_entrepot: 'IN_TRANSIT',
      retour_en_traitement: 'IN_TRANSIT', retour_recu: 'BACK_TO_VENDOR', retour_archive: 'BACK_TO_VENDOR', annule: 'FAILED',
    }
    expect(Object.keys(ECOTRACK_STATUSES).sort()).toEqual(Object.keys(expected).sort())
    for (const [k, phase] of Object.entries(expected)) expect(ecotrackStatusPhase(k)).toBe(phase)
    for (const k of Object.keys(expected)) expect(isEcotrackReturnStatus(k)).toBe(k.startsWith('retour_'))
  })

  it('« payé_et_archivé » (accents, vu dans un exemple de la doc) = paye_et_archive', () => {
    expect(ecotrackStatusPhase('payé_et_archivé')).toBe('DELIVERED')
    expect(isEcotrackDeliveredStatus('payé_et_archivé')).toBe(true)
    expect(isEcotrackTerminalStatus('payé_et_archivé')).toBe(true)
  })

  it('activités de l’historique et libellés de get/trackings/info', () => {
    expect(Object.keys(ECOTRACK_ACTIVITIES)).toHaveLength(11)
    expect(ecotrackStatusPhase('order_information_received_by_carrier')).toBe('CREATED')
    for (const a of ['picked', 'accepted_by_carrier', 'dispatched_to_driver', 'attempt_delivery']) expect(ecotrackStatusPhase(a)).toBe('IN_TRANSIT')
    expect(ecotrackStatusPhase('return_asked')).toBe('IN_TRANSIT')
    expect(isEcotrackReturnStatus('return_in_transit')).toBe(true)
    expect(ecotrackStatusPhase('Return_received')).toBe('BACK_TO_VENDOR')
    for (const a of ['livred', 'encaissed', 'payed']) expect(ecotrackStatusPhase(a)).toBe('DELIVERED')
    expect(ecotrackStatusPhase('Prêt à expédier')).toBe('CREATED')
    expect(ecotrackStatusPhase('Retours reçu')).toBe('BACK_TO_VENDOR')
    expect(ecotrackStatusPhase('Livre encaissé non payé')).toBe('DELIVERED')
  })

  it('inconnu (dont notification_on_order) : « en cours » ; aucun état : créé', () => {
    expect(ecotrackStatusPhase('notification_on_order')).toBe('UNKNOWN')
    expect(ecotrackStatusPhase('nouveau_statut')).toBe('UNKNOWN')
    expect(ecotrackStatusPhase(null)).toBe('CREATED')
    expect(computeLogisticStatus('ECOTRACK', 'REPAIR_RESEND', [{ role: 'NEW', rawStateName: 'nouveau_statut', isReturn: false }])).toBe('IN_PROGRESS')
  })

  it('terminaux supposés (non confirmés) : paye_et_archive, retour_recu, retour_archive, annule', () => {
    expect([...ECOTRACK_TERMINAL_STATUSES].sort()).toEqual(['annule', 'paye_et_archive', 'retour_archive', 'retour_recu'])
  })

  it('enlèvement (colis RETURN) livré = revenu chez le marchand (sens à confirmer)', () => {
    expect(ecotrackStatusPhase('livred', 'NEW')).toBe('DELIVERED')
    expect(ecotrackStatusPhase('livred', 'RETURN')).toBe('BACK_TO_VENDOR')
    expect(computeLogisticStatus('ECOTRACK', 'REPAIR_PICKUP', [{ role: 'RETURN', rawStateName: 'livred', isReturn: false }])).toBe('COMPLETED')
  })

  it('« À valider dans Ecotrack » pour prete_a_expedier', () => {
    expect(ecotrackAdapter.parcelStateLabel!('prete_a_expedier')).toBe(ECOTRACK_PENDING_VALIDATION_LABEL)
    expect(ecotrackAdapter.parcelStateLabel!('en_livraison')).toBeNull()
  })

  it('dates : AAAA-MM-JJ + HH:MM à l’heure d’Alger ; illisible : null', () => {
    expect(parseEcotrackActivityDate('2026-12-06', '15:00')).toEqual(new Date('2026-12-06T14:00:00Z'))
    expect(parseEcotrackActivityDate('06-12-2026', '15:30:10')).toEqual(new Date('2026-12-06T14:30:10Z'))
    expect(parseEcotrackActivityDate('2026-12-06 15:00:00', '09:00')).toEqual(new Date('2026-12-06T14:00:00Z'))
    expect(parseEcotrackActivityDate('2026-12-06', null)).toEqual(new Date('2026-12-05T23:00:00Z'))
    expect(parseEcotrackDate('2026-02-30')).toBeNull()
    expect(parseEcotrackDate('2026-12-06T10:00:00.000000Z')).toEqual(new Date('2026-12-06T10:00:00Z'))
    expect(parseEcotrackActivityDate('hier', '10:00')).toBeNull()
  })
})

// ── Vérification du colis d'origine ──────────────────────────────────────────

const verify = (o: { orderId?: string; trackingNumber?: string | null; phone?: string | null; orderDate?: Date | null } = {}) =>
  verifyClaimShipment({
    vendorId: VENDOR, orderId: o.orderId ?? 'CMD-1', customerPhone: o.phone === undefined ? '0555123456' : o.phone,
    productSku: null, productName: 'Nike Air Max 42', trackingNumber: o.trackingNumber, orderDate: o.orderDate,
  })

describe('vérification par n° de suivi : commande relue (reference === n° de commande), puis historique', () => {
  it('livré (activité livred) : VERIFIED, date de livraison = date de livred, aucun parcours de get/orders', async () => {
    fake.state.orders.push(ecotrackOrder({ tracking: 'ECQ777', reference: 'CMD-1' }))
    fake.state.activity.ECQ777 = [
      act('order_information_received_by_carrier', '2026-12-01'),
      act('livred', '2026-12-06', '15:00'),
      act('encaissed', '2026-12-08'),
    ]
    const res = await verify({ trackingNumber: ' ECQ777 ' })
    expect(res).toMatchObject({
      outcome: 'recorded',
      shipment: {
        provider: 'ECOTRACK', externalParcelId: 'ECQ777', trackingNumber: 'ECQ777', verificationStatus: 'VERIFIED',
        deliveredAt: new Date('2026-12-06T14:00:00Z'), flags: [],
      },
    })
    // Lecture ciblée de la commande par n° de suivi (une seule page), puis son historique.
    expect(paths()).toEqual(['GET /api/v1/get/orders', 'GET /api/v1/get/tracking/info'])
    expect(fake.state.requests[0].url.searchParams.get('tracking')).toBe('ECQ777')
    expect(fake.state.requests[1].url.searchParams.get('tracking')).toBe('ECQ777')
    expectOnlyHost(ANDERSON)
  })

  it('n° de suivi d’une AUTRE commande du marchand : PARCEL_NOT_FOUND, colis jamais retenu', async () => {
    fake.state.orders.push(ecotrackOrder({ tracking: 'ECQ888', reference: 'CMD-2' }))
    fake.state.activity.ECQ888 = [act('livred', '2026-12-06')]
    const res = await verify({ orderId: 'CMD-1', trackingNumber: 'ECQ888' })
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'PARCEL_NOT_FOUND', externalParcelId: null } })
    // Historique jamais lu : la commande ne correspond pas.
    expect(paths()).toEqual(['GET /api/v1/get/orders'])
  })

  it('commande sans reference, ou reference voisine (CMD-10, cmd-1) : refusée', async () => {
    fake.state.orders.push(
      ecotrackOrder({ tracking: 'ECQ1A', reference: null }),
      ecotrackOrder({ tracking: 'ECQ1B', reference: 'CMD-10' }),
      ecotrackOrder({ tracking: 'ECQ1C', reference: 'cmd-1' }),
    )
    for (const t of ['ECQ1A', 'ECQ1B', 'ECQ1C']) {
      fake.state.activity[t] = [act('livred', '2026-12-06')]
      expect(await verify({ trackingNumber: t })).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND', externalParcelId: null } })
    }
  })

  it('pas encore livré : refus PARCEL_NOT_DELIVERED ; retour sans livraison : PARCEL_RETURNED', async () => {
    fake.state.orders.push(ecotrackOrder({ tracking: 'ECQ1', status: 'en_livraison' }), ecotrackOrder({ tracking: 'ECQ2', status: 'en_livraison' }))
    fake.state.activity.ECQ1 = [act('dispatched_to_driver', '2026-12-06')]
    expect(await verify({ trackingNumber: 'ECQ1' })).toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
    fake.state.activity.ECQ2 = [act('attempt_delivery', '2026-12-06'), act('return_asked', '2026-12-07')]
    expect(await verify({ trackingNumber: 'ECQ2' })).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
  })

  it('n° inconnu : PARCEL_NOT_FOUND ; Ecotrack injoignable : UNVERIFIED, n° fourni JAMAIS retenu comme colis', async () => {
    expect(await verify({ trackingNumber: 'ECQ404' })).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
    fake.networkError()
    expect(await verify({ trackingNumber: 'ECQ9' })).toMatchObject({
      outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null, trackingNumber: null, deliveredAt: null },
    })
  })

  it('erreur APRÈS la lecture de la commande (historique) : seul le colis de CETTE commande est gardé', async () => {
    fake.state.orders.push(ecotrackOrder({ tracking: 'ECQ55', reference: 'CMD-1', status: 'en_livraison' }))
    // get/orders répond (commande de CMD-1), puis get/tracking/info échoue.
    fake.respond({
      status: 200,
      body:   {
        current_page: 1, data: [ecotrackOrder({ tracking: 'ECQ55', reference: 'CMD-1', status: 'en_livraison' })],
        last_page: 1, next_page_url: null, per_page: 50, total: 1,
      },
    })
    fake.networkError()
    expect(await verify({ trackingNumber: 'ECQ55' })).toMatchObject({
      shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: 'ECQ55' },
    })
  })

  it('n° de suivi inutilisable (espaces, caractères) : ignoré, recherche par n° de commande', async () => {
    fake.state.orders.push(ecotrackOrder({ tracking: 'ECQ5' }))
    fake.state.activity.ECQ5 = [act('livred', '2026-12-06')]
    expect(await verify({ trackingNumber: 'ECQ 5 <b>' })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED' } })
    expect(paths()[0]).toBe('GET /api/v1/get/orders')
  })
})

describe('vérification par parcours : get/orders paginé, correspondance exacte de reference', () => {
  function fill(n: number, from = 0) {
    for (let i = from; i < from + n; i++) fake.state.orders.push(ecotrackOrder({ reference: `AUTRE-${i}`, status: 'en_livraison' }))
  }

  it('trouvé page 3 : exact (CMD-1 ≠ CMD-10), 90 derniers jours, puis historique pour la date', async () => {
    fill(80)
    fake.state.orders.push(ecotrackOrder({ reference: 'CMD-10' }))
    const mine = ecotrackOrder({ reference: 'CMD-1', status: 'paye_et_archive' })
    fake.state.orders.push(mine)
    fill(5, 100)
    fake.state.activity[mine.tracking] = [act('livred', '2026-12-04', '11:30')]
    const res = await verify()
    expect(res).toMatchObject({
      shipment: { verificationStatus: 'VERIFIED', externalParcelId: mine.tracking, deliveredAt: new Date('2026-12-04T10:30:00Z'), flags: [] },
    })
    expect(paths()).toEqual([
      'GET /api/v1/get/orders', 'GET /api/v1/get/orders', 'GET /api/v1/get/orders', 'GET /api/v1/get/tracking/info',
    ])
    const first = fake.state.requests[0].url.searchParams
    expect(first.get('page')).toBe('1')
    const start = new Date(`${first.get('start_date')}T00:00:00Z`).getTime()
    const end   = new Date(`${first.get('end_date')}T00:00:00Z`).getTime()
    expect((end - start) / 86_400_000).toBe(90)
    expectOnlyHost(ANDERSON)
  })

  it('date de commande connue : start_date = date − 3 jours, end_date = date + 7 jours (jours d’Alger)', async () => {
    fill(45)
    const mine = ecotrackOrder({ reference: 'CMD-1' })
    fake.state.orders.push(mine, ecotrackOrder({ reference: 'CMD-10' }), ecotrackOrder({ reference: 'cmd-1' }))
    fake.state.activity[mine.tracking] = [act('livred', '2026-11-22', '10:00')]
    expect(await verify({ orderDate: new Date('2026-11-20T10:00:00Z') })).toMatchObject({
      shipment: { verificationStatus: 'VERIFIED', externalParcelId: mine.tracking },
    })
    const orderPages = fake.state.requests.filter((r) => r.url.pathname === '/api/v1/get/orders')
    expect(orderPages).toHaveLength(2)
    for (const r of orderPages) {
      expect(r.url.searchParams.get('start_date')).toBe('2026-11-17')
      expect(r.url.searchParams.get('end_date')).toBe('2026-11-27')
    }
  })

  it('fenêtre calculée sur le jour d’Alger ; sans date (ou date illisible) : 90 derniers jours', () => {
    expect(ecotrackSearchRange(new Date('2026-11-20T23:30:00Z'))).toEqual({ startDate: '2026-11-18', endDate: '2026-11-28' })
    const now = new Date('2026-12-13T09:00:00Z')
    expect(ecotrackSearchRange(null, now)).toEqual({ startDate: '2026-09-14', endDate: '2026-12-13' })
    expect(ecotrackSearchRange(new Date('pas une date'), now)).toEqual({ startDate: '2026-09-14', endDate: '2026-12-13' })
  })

  it('date de commande connue : même limite de 10 pages', async () => {
    fill(40 * 12)
    expect(await verify({ orderDate: new Date('2026-11-20T10:00:00Z') })).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(fake.state.requests).toHaveLength(ECOTRACK_SEARCH_MAX_PAGES)
  })

  it('sans date de commande : 90 derniers jours, comportement inchangé', async () => {
    const mine = ecotrackOrder()
    fake.state.orders.push(mine)
    fake.state.activity[mine.tracking] = [act('livred', '2026-12-06')]
    expect(await verify({ orderDate: null })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED' } })
    const q = fake.state.requests[0].url.searchParams
    const days = (new Date(`${q.get('end_date')}T00:00:00Z`).getTime() - new Date(`${q.get('start_date')}T00:00:00Z`).getTime()) / 86_400_000
    expect(days).toBe(90)
  })

  it('statuts de livraison : livré même sans activité livred (date inconnue) ; accents tolérés', async () => {
    const mine = ecotrackOrder({ status: 'payé_et_archivé' })
    fake.state.orders.push(mine)
    fake.state.activity[mine.tracking] = []
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', deliveredAt: null } })
  })

  it('statut retour_* : refus PARCEL_RETURNED, sans lire l’historique', async () => {
    fake.state.orders.push(ecotrackOrder({ status: 'retour_recu' }))
    expect(await verify()).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
    expect(paths()).toEqual(['GET /api/v1/get/orders'])
  })

  it('en cours ou annulé : PARCEL_NOT_DELIVERED', async () => {
    const o = ecotrackOrder({ status: 'en_livraison' })
    fake.state.orders.push(o)
    fake.state.activity[o.tracking] = [act('dispatched_to_driver', '2026-12-06')]
    expect(await verify()).toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
  })

  it('téléphone différent : écart signalé ; données client en clair comparées', async () => {
    const o = ecotrackOrder({ phone: '0661000000', phone_2: '+213 770 11 22 33' })
    fake.state.orders.push(o)
    fake.state.activity[o.tracking] = [act('livred', '2026-12-06')]
    expect(await verify({ phone: '0555123456' })).toMatchObject({ shipment: { flags: ['PHONE_MISMATCH'] } })
    expect(await verify({ phone: '0770112233' })).toMatchObject({ shipment: { flags: [] } })
  })

  it('introuvable ou plusieurs commandes : PARCEL_NOT_FOUND', async () => {
    fill(3)
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
    fake.state.orders.push(ecotrackOrder(), ecotrackOrder())
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND', externalParcelId: null } })
  })

  it('limite de pages : 10 pages lues, colis au-delà → UNVERIFIED, jamais PARCEL_NOT_FOUND', async () => {
    fill(40 * 12)
    fake.state.orders.push(ecotrackOrder())
    expect(await verify()).toMatchObject({
      outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null, verifiedAt: null },
    })
    expect(h.mockLog.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ reason: 'search_truncated' }))
    expect(fake.state.requests).toHaveLength(ECOTRACK_SEARCH_MAX_PAGES)
    expect(fake.state.requests.at(-1)!.url.searchParams.get('page')).toBe('10')
  })

  it('429, réponse success:false, lenteur : UNVERIFIED, rien n’est conclu', async () => {
    fill(50)
    fake.respond({ status: 200, body: { success: false, error: 10001, message: 'x' } })
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    resetEcotrackLimiter()
    fake.respond({ status: 429, headers: { 'Retry-After': '60' }, body: { message: 'Too Many Attempts.' } })
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('lent : délai dépassé → error timeout (jamais levé), donc UNVERIFIED', async () => {
    fake.hang()
    const signal = AbortSignal.timeout(20)
    expect(await ecotrackAdapter.findOriginalShipment(CREDS, 'CMD-1', { signal })).toEqual({ status: 'error', code: 'timeout', parcel: null })
    fake.hang()
    // N° de suivi fourni par le client, commande non relue : rien n'est retenu.
    expect(await ecotrackAdapter.findOriginalShipment(CREDS, 'CMD-1', { signal: AbortSignal.timeout(20), trackingNumber: 'ECQ9' }))
      .toEqual({ status: 'error', code: 'timeout', parcel: null })
  })

  it('token refusé (401) : UNVERIFIED et intégration « à reconnecter »', async () => {
    h.mockCreds.mockImplementation(async (_v: string, provider: string) =>
      provider === 'ECOTRACK' ? { ok: true, credentials: { ...CREDS, apiToken: 'revoque' } } : { ok: false, reason: 'not_connected' })
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, 'ECOTRACK')
  })
})

// ── Opérations ───────────────────────────────────────────────────────────────

describe('opérations : demandes construites', () => {
  it("échange : type 2, produit_a_recuperer, montant choisi, client, commune et mode (domicile) du colis d'origine", async () => {
    const o = ecotrackOrder({ phone: '+213 555 12 34 56', phone_2: '0661000000' })
    fake.state.orders.push(o)
    const req = await ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(o.tracking, { amount: 700.4 }))
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    expect(req).toEqual({
      role: 'NEW', validate: true,
      order: {
        reference: ref, nom_client: 'Ahmed Benali', telephone: '0555123456', telephone_2: '0661000000',
        adresse: '12 rue des Oliviers', commune: 'Bir Mourad Raïs', code_wilaya: 16, stop_desk: 0,
        montant: 700, type: 2, produit: 'Nike Air Max 42', produit_a_recuperer: 'Nike Air Max 42',
        remarque: 'Flowmerce – réclamation 000000ECOT (échange)',
      },
    })
    expect(paths()).toEqual(['GET /api/v1/get/orders', 'GET /api/v1/get/orders/status'])
    expect(fake.state.requests[0].url.searchParams.get('tracking')).toBe(o.tracking)
  })

  it('remboursement et réparation étape 1 : PICKUP (type 3), montant 0, colis retour', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    const refundRef = `FLW-${CLAIM.toUpperCase()}-RMB`
    const pickupRef = `FLW-${CLAIM.toUpperCase()}-PCK`
    const refund = await ecotrackAdapter.buildOperation(CREDS, 'REFUND', opInput(o.tracking, { amount: 8900 }))
    expect(refund).toMatchObject({ role: 'RETURN', order: { type: 3, montant: 0, reference: refundRef } })
    expect(refund.order).not.toHaveProperty('produit_a_recuperer')
    const pickup = await ecotrackAdapter.buildOperation(CREDS, 'REPAIR_PICKUP', opInput(o.tracking))
    expect(pickup).toMatchObject({ role: 'RETURN', order: { type: 3, montant: 0, reference: pickupRef } })
  })

  it('renvoi : type 1, montant 0 ; un autre montant est refusé avant tout appel de création', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    const ref = `FLW-${CLAIM.toUpperCase()}-REN`
    expect(await ecotrackAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(o.tracking)))
      .toMatchObject({ role: 'NEW', order: { type: 1, montant: 0, reference: ref } })
    await expect(ecotrackAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(o.tracking, { amount: 500 })))
      .rejects.toThrow('Renvoi Anderson Delivery sans encaissement')
  })

  it('colis d’origine archivé (absent de get/orders) ou incomplet : refus clair, rien n’est créé', async () => {
    await expect(ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput('ECQ-ARCH')))
      .rejects.toThrow('Colis d’origine ECQ-ARCH introuvable chez Anderson Delivery (commande archivée ?)')
    const noPhone = ecotrackOrder({ phone: '12' })
    const noWilaya = ecotrackOrder({ wilaya_id: null })
    fake.state.orders.push(noPhone, noWilaya)
    await expect(ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(noPhone.tracking))).rejects.toThrow('Téléphone du client')
    await expect(ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(noWilaya.tracking))).rejects.toThrow('Wilaya du colis')
    expect(fake.state.requests.every((r) => r.method === 'GET')).toBe(true)
  })

  it('aperçu : produit du colis d’origine, mode prérempli, frais estimés via get/fees (échange, wilaya 16)', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    expect(await ecotrackAdapter.previewOperation(CREDS, 'EXCHANGE', { externalParcelId: o.tracking, matchedProductSku: null })).toEqual({
      products: [{ productId: o.tracking, name: 'Nike Air Max 42', sku: null }], preselectedProductId: o.tracking, estimatedFees: 700,
      deliveryMode: { value: 'HOME', detected: true, fees: { HOME: 700, STOP_DESK: 450 } },
    })
    expect(paths()).toEqual(['GET /api/v1/get/orders', 'GET /api/v1/get/orders/status', 'GET /api/v1/get/fees'])
    // Tarifs indisponibles : estimation « indisponible », l'aperçu reste utilisable.
    fake.respond({ status: 200, body: { current_page: 1, last_page: 1, data: [o] } })
    fake.respond({ status: 200, body: { [o.tracking]: { status: o.status, desk_commune: null } } })
    fake.respond({ status: 500 })
    expect(await ecotrackAdapter.previewOperation(CREDS, 'REFUND', { externalParcelId: o.tracking, matchedProductSku: null })).toMatchObject({
      estimatedFees: null, deliveryMode: { value: 'HOME', detected: true, fees: { HOME: null, STOP_DESK: null } },
    })
  })
})

describe('mode de livraison du colis d’origine : get/orders/status', () => {
  const target = (tracking: string) => ({ externalParcelId: tracking, matchedProductSku: null })

  it('stop desk détecté (champs desk_* renseignés) : « stop desk » prérempli, frais du bureau', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    fake.state.desks[o.tracking] = { desk_commune: 'Bir Mourad Raïs', desk_address: 'Agence Bir Mourad Raïs', desk_phone: '021000000' }
    expect(await ecotrackAdapter.previewOperation(CREDS, 'EXCHANGE', target(o.tracking))).toMatchObject({
      estimatedFees: 450,
      deliveryMode:  { value: 'STOP_DESK', detected: true, fees: { HOME: 700, STOP_DESK: 450 } },
    })
    const req = fake.state.requests.find((r) => r.url.pathname === '/api/v1/get/orders/status')!
    expect(req.url.searchParams.get('trackings')).toBe(o.tracking)
    expect(req.url.searchParams.get('api_token')).toBe(FAKE_ECOTRACK_TOKEN)
    expect(req.url.searchParams.has('status')).toBe(false)
    expect(req.url.host).toBe(ANDERSON)
    // Sans choix du marchand (appel hors fenêtre), le mode détecté est repris.
    expect(await ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(o.tracking))).toMatchObject({ order: { stop_desk: 1 } })
  })

  it('un seul champ de bureau suffit ; vides, « - » ou null : domicile', () => {
    expect(stopDeskOfStatusRecord({ status: 'en_livraison', desk_map_link: 'https://maps.example/x' })).toBe(1)
    expect(stopDeskOfStatusRecord({ status: 'en_livraison', desk_phone: '  ', desk_address: '-', desk_commune: null })).toBe(0)
    expect(stopDeskOfStatusRecord({ status: 'en_livraison' })).toBe(0)
  })

  it('domicile détecté : « domicile » prérempli, sans avertissement', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    expect((await ecotrackAdapter.previewOperation(CREDS, 'REPAIR_RESEND', target(o.tracking))).deliveryMode)
      .toEqual({ value: 'HOME', detected: true, fees: { HOME: 600, STOP_DESK: 400 } })
  })

  it('formes de réponse tolérées ; colis absent ou ambigu : non détecté', () => {
    const rec = { status: 'en_livraison', desk_commune: 'Hydra' }
    expect(readOrderStatusRecord({ ECQ1: rec }, 'ECQ1')).toBe(rec)
    expect(readOrderStatusRecord(rec, 'ECQ1')).toBe(rec)
    expect(readOrderStatusRecord([rec], 'ECQ1')).toBe(rec)
    expect(readOrderStatusRecord({ data: [rec] }, 'ECQ1')).toBe(rec)
    expect(readOrderStatusRecord([{ ...rec, order_id: 'ECQ2' }, { ...rec, order_id: 'ECQ1', desk_commune: null }], 'ECQ1'))
      .toEqual({ ...rec, order_id: 'ECQ1', desk_commune: null })
    expect(readOrderStatusRecord([rec, { ...rec }], 'ECQ1')).toBeNull()
    expect(readOrderStatusRecord({}, 'ECQ1')).toBeNull()
    expect(readOrderStatusRecord('VALID', 'ECQ1')).toBeNull()
  })

  it.each([
    ['HTTP 503',                     { status: 503 }],
    ['success:false en HTTP 200',    { status: 200, body: { success: false, error: 10001, message: 'x' } }],
    ['colis absent de la réponse',   { status: 200, body: {} }],
    ['429',                          { status: 429, headers: { 'Retry-After': '60' }, body: { message: 'Too Many Attempts.' } }],
  ])('échec de détection (%s) : « domicile » prérempli, avertissement « non détecté »', async (_label, response) => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    fake.state.desks[o.tracking] = { desk_commune: 'Hydra' }
    fake.respond({ status: 200, body: { current_page: 1, last_page: 1, data: [o] } })
    fake.respond(response)
    const preview = await ecotrackAdapter.previewOperation(CREDS, 'EXCHANGE', target(o.tracking))
    expect(preview.deliveryMode).toMatchObject({ value: 'HOME', detected: false })
    expect(JSON.stringify(h.mockLog.warn.mock.calls)).not.toContain(FAKE_ECOTRACK_TOKEN)
  })

  it('échec de détection sans choix du marchand : domicile (0) envoyé, la création n’est pas bloquée', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    fake.respond({ status: 200, body: { current_page: 1, last_page: 1, data: [o] } })
    fake.respond({ status: 503 })
    expect(await ecotrackAdapter.buildOperation(CREDS, 'REFUND', opInput(o.tracking))).toMatchObject({ order: { stop_desk: 0, type: 3 } })
    expect(h.mockLog.warn).toHaveBeenCalledWith('delivery.ecotrack_mode_undetected', { company: 'anderson', err: 'unreachable', apiCode: null })
  })

  it('choix du marchand : envoyé tel quel, sans relire le mode', async () => {
    const home = ecotrackOrder()
    const desk = ecotrackOrder()
    fake.state.orders.push(home, desk)
    fake.state.desks[desk.tracking] = { desk_commune: 'Hydra' }
    expect(await ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(home.tracking, { deliveryMode: 'STOP_DESK' })))
      .toMatchObject({ order: { stop_desk: 1 } })
    expect(await ecotrackAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(desk.tracking, { deliveryMode: 'HOME' })))
      .toMatchObject({ order: { stop_desk: 0 } })
    expect(paths()).not.toContain('GET /api/v1/get/orders/status')
  })
})

describe('opérations : création et validation', () => {
  it('validation automatique : create/order puis valid/order (ask_collection = 1)', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    const req = await ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(o.tracking, { amount: 0 }))
    fake.state.requests.length = 0
    const created = await ecotrackAdapter.createOperation(CREDS, 'EXCHANGE', req)
    const tracking = fake.state.orders.at(-1)!.tracking
    expect(created).toEqual({ parcels: [{ role: 'NEW', externalParcelId: tracking, trackingNumber: tracking }], deliveryPrice: null, returnPrice: null })
    expect(paths()).toEqual(['POST /api/v1/create/order', 'POST /api/v1/valid/order'])
    expect(fake.state.requests[0].headers.get('content-type')).toBe('application/json')
    expect(fake.state.requests[0].body).toEqual(req.order)
    expect(fake.state.validated).toEqual([{ tracking, ask_collection: 1 }])
    expectOnlyHost(ANDERSON)
  })

  it('« Je valide moi-même dans Ecotrack » : jamais de valid/order, colis « À valider »', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    const req = await ecotrackAdapter.buildOperation(SELF, 'EXCHANGE', opInput(o.tracking))
    expect(req.validate).toBe(false)
    const created = await ecotrackAdapter.createOperation(SELF, 'EXCHANGE', req)
    expect(created.parcels[0]).toMatchObject({ initialState: 'prete_a_expedier' })
    expect(fake.state.validated).toHaveLength(0)
    expect(paths()).not.toContain('POST /api/v1/valid/order')
  })

  it('valid/order en échec (success:false) : colis créé gardé, « À valider », jamais de doublon', async () => {
    const o = ecotrackOrder()
    fake.state.orders.push(o)
    fake.state.validateResult = { status: 200, body: { success: false, error: 10001, message: 'Commande non modifiable' } }
    const req = await ecotrackAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput(o.tracking))
    const created = await ecotrackAdapter.createOperation(CREDS, 'REPAIR_RESEND', req)
    expect(created.parcels[0]).toMatchObject({ role: 'NEW', initialState: 'prete_a_expedier' })
    expect(fake.state.created).toHaveLength(1)
    expect(h.mockLog.warn).toHaveBeenCalledWith('delivery.ecotrack_validation_failed', { company: 'anderson', err: 'unexpected', apiCode: 10001 })
    expect(JSON.stringify(h.mockLog.warn.mock.calls)).not.toContain(FAKE_ECOTRACK_TOKEN)
  })

  it('messages d’erreur au nom de la société', () => {
    const err = (code: 'unauthorized' | 'rate_limited' | 'unreachable' | 'timeout') => new EcotrackError(code, 'Anderson Delivery')
    expect(ecotrackAdapter.errorMessage(err('unauthorized'), 'read')).toBe('Token Anderson Delivery refusé. Reconnectez Anderson Delivery dans Intégration livraison.')
    expect(ecotrackAdapter.errorMessage(err('timeout'), 'create')).toBe('Anderson Delivery n’a pas répondu à temps. Statut incertain, vérification en cours.')
    expect(ecotrackAdapter.messages.credentialsUnreadable).toContain('Reconnectez-la')
  })
})

describe('opérations : de bout en bout avec le code métier commun', () => {
  let original: ReturnType<typeof ecotrackOrder>
  function seed(aiDecision: string, creds = CREDS) {
    h.mockCreds.mockImplementation(async (_v: string, provider: string) =>
      provider === 'ECOTRACK' ? { ok: true, credentials: creds } : { ok: false, reason: 'not_connected' })
    original = ecotrackOrder()
    fake.state.orders.push(original)
    h.db.t.integrations.push({ id: 'intE', vendorId: VENDOR, provider: 'ECOTRACK', isActive: true, carrierKey: creds.company })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Benali', customerPhone: '0555123456',
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'ECOTRACK', externalParcelId: original.tracking, matchedProductSku: null, verificationStatus: 'VERIFIED' },
    })
  }
  const claimRow = async () => (await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }))! as never

  it('échange : créé et validé, suivi sur le nouveau colis ; nom affiché = la société', async () => {
    seed('Exchange')
    expect(availableActions(await claimRow(), true)).toEqual(['EXCHANGE'])
    const view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view).toMatchObject({ providerName: 'Anderson Delivery', actions: ['EXCHANGE'], manualActions: [] })
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: true, draft: { estimatedFees: 700, amounts: { CUSTOMER: 700 } } })
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 700, feePayer: 'CUSTOMER' })
    expect(res).toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.created).toMatchObject([{ type: 2, montant: 700, produit_a_recuperer: 'Nike Air Max 42' }])
    expect(fake.state.validated).toHaveLength(1)
    expect(h.db.t.operations).toMatchObject([{ provider: 'ECOTRACK', type: 'EXCHANGE', requestStatus: 'CREATED', manualStep: null }])
    expect(h.db.t.parcels).toMatchObject([{ role: 'NEW', rawStateName: null }])
  })

  it('remboursement : PICKUP créé + étape « Remboursement effectué » ; terminé seulement à la confirmation', async () => {
    seed('Refund')
    const prep = await prepareOperation(VENDOR, CLAIM, 'REFUND')
    expect(prep).toMatchObject({ ok: true, draft: { followUpStep: 'REFUND_PAID', amounts: { VENDOR: 8900 } } })
    expect(prep.ok && prep.draft.manualStep).toBeFalsy()

    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REFUND', amount: 8900, feePayer: 'VENDOR' })
    expect(res).toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.created).toMatchObject([{ type: 3, montant: 0 }])
    const op = h.db.t.operations[0]
    expect(op).toMatchObject({ type: 'REFUND', amount: 8900, requestStatus: 'CREATED', manualStep: 'REFUND_PAID', manualConfirmedAt: null })
    const tracking = fake.state.orders.at(-1)!.tracking
    expect(h.db.t.parcels).toMatchObject([{ role: 'RETURN', externalParcelId: tracking }])

    // Le produit revient chez le marchand : en cours, pas terminé (argent à rendre).
    fake.state.activity[tracking] = [act('picked', '2026-12-07'), act('livred', '2026-12-08')]
    const polled = await refreshClaimParcels(CLAIM)
    expect(polled.transitions).toEqual([{ operationId: op.id, type: 'REFUND', from: 'CREATED', to: 'IN_PROGRESS' }])
    let view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ logisticStatus: 'IN_PROGRESS', canConfirm: true, manualStep: 'REFUND_PAID' })
    expect(view.operations[0].parcels[0]).toMatchObject({ roleLabel: 'Colis retour', stateLabel: 'Revenu chez le marchand' })
    expect(view.status).toMatchObject({ label: 'Remboursement à effectuer' })

    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: op.id })).toMatchObject({ ok: true })
    view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ logisticStatus: 'COMPLETED', canConfirm: false })
    expect(view.status).toMatchObject({ label: 'Remboursement terminé' })
    expect(withManualStep('COMPLETED', 'REFUND_PAID', null)).toBe('IN_PROGRESS')
  })

  it('réparation : PICKUP puis renvoi (type 1, montant 0) une fois le produit revenu', async () => {
    seed('Repair')
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_PICKUP', amount: 0, feePayer: 'VENDOR' }))
      .toEqual({ ok: true, operationId: expect.any(String) })
    const pickupTracking = fake.state.orders.at(-1)!.tracking
    expect(h.db.t.operations[0]).toMatchObject({ manualStep: null })
    fake.state.activity[pickupTracking] = [act('livred', '2026-12-08')]
    expect((await refreshClaimParcels(CLAIM)).transitions).toMatchObject([{ type: 'REPAIR_PICKUP', to: 'COMPLETED' }])

    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_RESEND', amount: 0, feePayer: 'VENDOR' }))
      .toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.created.map((c) => [c.type, c.montant])).toEqual([[3, 0], [1, 0]])
  })

  it('validation manuelle : opération affichée « À valider dans Ecotrack »', async () => {
    seed('Exchange', SELF)
    await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(fake.state.validated).toHaveLength(0)
    expect(h.db.t.parcels[0]).toMatchObject({ rawStateName: 'prete_a_expedier' })
    const view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0].parcels[0]).toMatchObject({ stateLabel: 'À valider dans Ecotrack', unknownState: false })
    expect(view.operations[0].logisticStatus).toBe('CREATED')
  })

  it('refus en HTTP 200 (10002) : opération FAILED, motif au nom de la société, nouvelle tentative permise', async () => {
    seed('Exchange')
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = { status: 200, body: { success: false, error: 10002, message: 'Pas de livraison pour la wilaya sélectionnée' } }
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' }))
      .toMatchObject({ ok: false, error: 'Anderson Delivery a refusé la demande : Pas de livraison pour la wilaya sélectionnée' })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(h.db.t.parcels).toHaveLength(0)
    expect(availableActions(await claimRow(), true)).toEqual(['EXCHANGE'])
  })

  it('refus certain puis relance : get/orders cherché AVANT create/order (référence par réclamation)', async () => {
    seed('Exchange')
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = { status: 200, body: { success: false, error: 10002, message: 'Wilaya fermée' } }
    await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED', externalReference: ref })
    delete fake.state.createResult[ref]
    fake.state.requests.length = 0

    expect((await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })).ok).toBe(true)
    const order = fake.state.requests.map((r) => `${r.method} ${r.url.pathname}`)
    expect(order.indexOf('GET /api/v1/get/orders')).toBeLessThan(order.indexOf('POST /api/v1/create/order'))
  })

  it('issue inconnue (5xx) : UNKNOWN « Statut incertain », second clic sans nouvel appel create/order', async () => {
    seed('Exchange')
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = { status: 503, body: {} }
    const first = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(first).toEqual({ ok: false, code: 'uncertain', error: 'Statut incertain, vérification en cours.' })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN' })
    expect(availableActions(await claimRow(), true)).toEqual([])

    delete fake.state.createResult[ref]
    const again = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(again).toMatchObject({ ok: false, code: 'uncertain' })
    expect(fake.state.created).toHaveLength(1)
  })

  it('créée chez Ecotrack mais réponse perdue : la vérification la retrouve par référence et la rattache', async () => {
    seed('Exchange')
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    // La commande existe chez Ecotrack (traitée), mais la réponse est un 504.
    const lost = ecotrackOrder({ reference: ref, tracking: 'ECQLOST1', status: 'prete_a_expedier' })
    fake.state.orders.push(lost)
    fake.state.createResult[ref] = { status: 504, body: {} }
    await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(h.db.t.operations[0].requestStatus).toBe('UNKNOWN')
    delete fake.state.createResult[ref]

    const opId = h.db.t.operations[0].id
    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([opId])
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'CREATED', errorMessage: null })
    expect(h.db.t.parcels).toMatchObject([{ operationId: opId, role: 'NEW', externalParcelId: 'ECQLOST1', rawStateName: 'prete_a_expedier' }])
    expect(fake.state.created).toHaveLength(1)
  })

  /** Commandes d'autres références : plus de 10 pages de 40, la recherche est tronquée. */
  const fillBeyondSearchLimit = () => {
    for (let i = 0; i < 40 * (ECOTRACK_SEARCH_MAX_PAGES + 2); i++) {
      fake.state.orders.push(ecotrackOrder({ reference: `AUTRE-${i}`, status: 'en_livraison' }))
    }
  }
  const getOrdersCalls = () => fake.state.requests.filter((r) => r.url.pathname === '/api/v1/get/orders')

  it('recherche par référence : absence affirmée seulement après un parcours complet', async () => {
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    const lookup = () => ecotrackAdapter.findExistingOperation!(CREDS, 'EXCHANGE', { reference: ref, since: new Date() })
    for (let i = 0; i < 3; i++) fake.state.orders.push(ecotrackOrder({ reference: `AUTRE-${i}` }))
    expect(await lookup()).toBeNull()

    fillBeyondSearchLimit()
    fake.state.requests.length = 0
    await expect(lookup()).rejects.toMatchObject({ code: 'search_incomplete' })
    expect(getOrdersCalls()).toHaveLength(ECOTRACK_SEARCH_MAX_PAGES)
  })

  it('réponse perdue puis recherche tronquée : reste UNKNOWN, jamais FAILED ni recréée', async () => {
    seed('Exchange')
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = { status: 504, body: {} }
    await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(h.db.t.operations[0].requestStatus).toBe('UNKNOWN')
    delete fake.state.createResult[ref]
    const createdBefore = fake.state.created.length

    fillBeyondSearchLimit()
    // Bien au-delà du délai après lequel une opération introuvable passe en FAILED.
    h.db.t.operations[0].updatedAt = new Date(Date.now() - 60 * 60_000)
    fake.state.requests.length = 0
    await reconcileClaimOperations(VENDOR, CLAIM)
    expect(h.db.t.operations[0].requestStatus).toBe('UNKNOWN')
    expect(getOrdersCalls()).toHaveLength(ECOTRACK_SEARCH_MAX_PAGES)

    // Second clic : toujours incertain, aucun nouvel appel create/order.
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' }))
      .toMatchObject({ ok: false, code: 'uncertain' })
    expect(fake.state.created).toHaveLength(createdBefore)
    expect(fake.state.requests.some((r) => r.url.pathname === '/api/v1/create/order')).toBe(false)
  })

  it('relance après un refus, recherche tronquée : UNKNOWN « incertain », aucun create/order', async () => {
    seed('Exchange')
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    fake.state.createResult[ref] = { status: 200, body: { success: false, error: 10002, message: 'Wilaya fermée' } }
    await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(h.db.t.operations[0].requestStatus).toBe('FAILED')
    delete fake.state.createResult[ref]
    const createdBefore = fake.state.created.length

    fillBeyondSearchLimit()
    fake.state.requests.length = 0
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' }))
      .toEqual({ ok: false, code: 'uncertain', error: 'Statut incertain, vérification en cours.' })
    expect(h.db.t.operations[0].requestStatus).toBe('UNKNOWN')
    expect(fake.state.created).toHaveLength(createdBefore)
    expect(fake.state.requests.some((r) => r.url.pathname === '/api/v1/create/order')).toBe(false)
    expect(availableActions(await claimRow(), true)).toEqual([])
  })

  it('deux réclamations sur la même commande : chacune crée son propre colis (référence par réclamation)', async () => {
    seed('Exchange')
    const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
    // Opération d'une autre réclamation (même commande d'origine, même type), déjà suivie.
    // L'autre réclamation a sa propre référence basée sur SON claimId.
    const otherClaimId = 'clm_other'
    const otherRef = `FLW-${otherClaimId.toUpperCase()}-ECH`
    const foreign = ecotrackOrder({ reference: otherRef, tracking: 'ECQOTHER' })
    fake.state.orders.push(foreign)
    h.db.t.claims.push({ id: otherClaimId, vendorId: VENDOR })
    h.db.t.operations.push({ id: 'op-other', claimId: otherClaimId, provider: 'ECOTRACK', type: 'EXCHANGE', requestStatus: 'CREATED', externalReference: otherRef, updatedAt: new Date(), createdAt: new Date() })
    h.db.t.parcels.push({ id: 'pc-other', operationId: 'op-other', role: 'NEW', externalParcelId: 'ECQOTHER', trackingNumber: 'ECQOTHER' })

    // La réclamation actuelle crée son propre colis (référence différente)
    const first = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' })
    expect(first.ok).toBe(true)
    const mine = h.db.t.operations.find((o) => o.claimId === CLAIM)!
    expect(mine.requestStatus).toBe('CREATED')
    expect(mine.externalReference).toBe(ref)
    expect(h.db.t.parcels.filter((p) => p.operationId === mine.id)).toHaveLength(1)
    // Pas de warning 'delivery.operation_lookup_foreign' car les références sont différentes
    const foreignWarnings = h.mockLog.warn.mock.calls.filter((c) => c[0] === 'delivery.operation_lookup_foreign')
    expect(foreignWarnings).toHaveLength(0)
  })

  it('mode de livraison : prérempli dans le brouillon, choix du marchand envoyé à la création', async () => {
    seed('Exchange')
    fake.state.desks[original.tracking] = { desk_commune: 'Bir Mourad Raïs' }
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({
      ok: true,
      draft: {
        deliveryMode:  { value: 'STOP_DESK', detected: true, fees: { HOME: 700, STOP_DESK: 450 } },
        estimatedFees: 450,
        amounts:       { CUSTOMER: 450 },
      },
    })
    // Le marchand repasse à domicile.
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 700, feePayer: 'CUSTOMER', deliveryMode: 'HOME' }))
      .toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.created).toMatchObject([{ type: 2, stop_desk: 0, montant: 700 }])
  })

  it('mode non détecté : brouillon « domicile » avec detected false', async () => {
    seed('Refund')
    fake.respond({ status: 200, body: { current_page: 1, last_page: 1, data: [original] } })
    fake.respond({ status: 503 })
    expect(await prepareOperation(VENDOR, CLAIM, 'REFUND')).toMatchObject({
      ok: true, draft: { deliveryMode: { value: 'HOME', detected: false } },
    })
  })

  it('mode de livraison invalide : refusé avant tout appel', async () => {
    seed('Exchange')
    expect(await createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'RELAIS' as never,
    })).toEqual({ ok: false, code: 'invalid', error: 'Mode de livraison invalide.' })
    expect(fake.state.requests).toHaveLength(0)
  })

  it('textes client : remboursement organisé par la boutique, nom de la société', () => {
    const t = customerLogisticsText('REFUND', 'created', 8900, { carrier: 'Anderson Delivery', manual: true })
    expect(t.lines.join(' ')).toContain('Un livreur Anderson Delivery va passer récupérer le produit.')
    expect(t.lines.join(' ')).toContain('La boutique vous remboursera 8')
    expect(t.lines.join(' ')).not.toContain('le livreur vous rendra')
    const tg = customerLogisticsMessage({
      shop: 'S', orderId: 'CMD-1', customerName: 'A', type: 'REFUND', event: 'created', trackingNumber: null, amount: 100, manual: true,
    })
    expect(tg.text).toContain('La boutique vous remboursera')
    expect(tg.text).not.toContain('le livreur vous rendra')
  })
})

// ── Suivi par lots ───────────────────────────────────────────────────────────

describe('suivi : get/trackings/info par lots de 100, branché sur le polling', () => {
  function seedParcel(tracking: string, o: { type?: 'REPAIR_RESEND' | 'EXCHANGE'; claimId?: string } = {}) {
    const claimId = o.claimId ?? CLAIM
    if (!h.db.t.claims.some((c) => c.id === claimId)) h.db.t.claims.push({ id: claimId, vendorId: VENDOR })
    const now = new Date('2026-12-05T08:00:00Z')
    const opId = `op-${tracking}`
    h.db.t.operations.push({
      id: opId, claimId, provider: 'ECOTRACK', type: o.type ?? 'REPAIR_RESEND', requestStatus: 'CREATED', logisticStatus: 'CREATED',
      manualStep: null, manualConfirmedAt: null, completedAt: null, createdAt: now, updatedAt: now,
    })
    h.db.t.parcels.push({
      id: `pc-${tracking}`, operationId: opId, role: 'NEW', externalParcelId: tracking, trackingNumber: tracking,
      rawStateName: null, isReturn: false, lastEventAt: null, createdAt: now, updatedAt: now,
    })
    return opId
  }

  it('historique : activités → états datés à l’heure d’Alger, entrées illisibles écartées', async () => {
    fake.state.activity.ECQ1 = [
      act('picked', '2026-12-05', '09:00'),
      act('livred', 'pas une date'),
      { date: '2026-12-06', time: '10:00', status: '' },
      act('return_asked', '2026-12-06', '11:00'),
    ]
    expect(await ecotrackAdapter.fetchParcelHistory!(CREDS, 'ECQ1')).toEqual([
      { rawStatus: 'picked', isReturn: false, occurredAt: new Date('2026-12-05T08:00:00Z') },
      { rawStatus: 'return_asked', isReturn: true, occurredAt: new Date('2026-12-06T10:00:00Z') },
    ])
  })

  it('réponse de get/trackings/info : objet indexé ou liste (formes supposées), n° non demandés ignorés', () => {
    const a = [{ date: '2026-12-05', time: '09:00', status: 'picked' }]
    expect([...readTrackingsInfo({ T1: { activity: a }, X: { activity: a } }, ['T1', 'T2']).keys()]).toEqual(['T1'])
    expect([...readTrackingsInfo([{ tracking: 'T2', activity: a }], ['T1', 'T2']).keys()]).toEqual(['T2'])
    expect([...readTrackingsInfo({ data: [{ tracking: 'T1', activity: a }] }, ['T1']).keys()]).toEqual(['T1'])
    expect(readTrackingsInfo('n’importe quoi', ['T1']).size).toBe(0)
  })

  it('ouverture d’une réclamation : un seul appel pour tous ses colis, livré → renvoi terminé', async () => {
    const a = seedParcel('ECQA')
    seedParcel('ECQB', { type: 'EXCHANGE' })
    fake.state.activity.ECQA = [act('picked', '2026-12-05'), act('livred', '2026-12-06', '15:00')]
    fake.state.activity.ECQB = [act('dispatched_to_driver', '2026-12-06')]
    const summary = await refreshClaimParcels(CLAIM)
    expect(summary).toMatchObject({ polled: 2, newEvents: 3, errors: 0 })
    expect(summary.transitions).toEqual(expect.arrayContaining([
      { operationId: a, type: 'REPAIR_RESEND', from: 'CREATED', to: 'COMPLETED' },
      { operationId: 'op-ECQB', type: 'EXCHANGE', from: 'CREATED', to: 'IN_PROGRESS' },
    ]))
    expect(paths()).toEqual(['GET /api/v1/get/trackings/info'])
    expect(fake.state.requests[0].url.searchParams.getAll('trackings[]').sort()).toEqual(['ECQA', 'ECQB'])
    expect(h.db.t.parcels.find((p) => p.externalParcelId === 'ECQA')).toMatchObject({ rawStateName: 'livred', lastEventAt: new Date('2026-12-06T14:00:00Z') })
    expectOnlyHost(ANDERSON)
  })

  it('échange : colis passé en retour → échec', async () => {
    seedParcel('ECQR', { type: 'EXCHANGE' })
    fake.state.activity.ECQR = [act('attempt_delivery', '2026-12-06'), act('return_asked', '2026-12-07')]
    expect((await refreshClaimParcels(CLAIM)).transitions).toMatchObject([{ to: 'FAILED' }])
  })

  it('passage quotidien : 230 colis → 3 appels (100 + 100 + 30), sous 50/min par compte', async () => {
    for (let i = 0; i < 230; i++) {
      const t = `ECQ${String(i).padStart(4, '0')}`
      seedParcel(t, { claimId: `clm_${i}` })
      fake.state.activity[t] = [act('dispatched_to_driver', '2026-12-06')]
    }
    let now = 0
    const clock: Clock = { now: () => now, sleep: async (ms) => { now += ms } }
    const summary = await pollAllParcels({ clock })
    expect(summary).toMatchObject({ polled: 230, errors: 0 })
    expect(paths()).toEqual(Array(3).fill('GET /api/v1/get/trackings/info'))
    expect(fake.state.requests.map((r) => r.url.searchParams.getAll('trackings[]').length)).toEqual([100, 100, 30])
  })

  it('colis absent de la réponse : rien n’est appliqué, pas d’erreur ; 429 : compte arrêté, rien d’écrit', async () => {
    seedParcel('ECQ-ABSENT')
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ polled: 0, errors: 0, newEvents: 0 })
    h.mockRateLimit.mockResolvedValue(true)
    fake.respond({ status: 429, headers: { 'Retry-After': '60' }, body: { message: 'Too Many Attempts.' } })
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ polled: 0, errors: 1, newEvents: 0 })
    expect(h.db.t.parcelEvents).toHaveLength(0)
    expect(h.mockLog.warn).toHaveBeenCalledWith('delivery.poll_failed', expect.objectContaining({ provider: 'ECOTRACK', err: 'rate_limited' }))
  })

  it('colis terminé (livré) ou opération remboursée confirmée : plus interrogé', async () => {
    seedParcel('ECQD')
    fake.state.activity.ECQD = [act('livred', '2026-12-06')]
    await refreshClaimParcels(CLAIM)
    fake.state.requests.length = 0
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ skipped: 'nothing' })
    expect(fake.state.requests).toHaveLength(0)
  })
})

// ── Fabrique ─────────────────────────────────────────────────────────────────

describe('fabrique : adaptateur paramétré par la liste des sociétés', () => {
  it('société absente de la liste fournie : aucun appel, erreur', async () => {
    const onlyDhd = createEcotrackAdapter({ companies: [ecotrackCompany('dhd')!] })
    expect(await onlyDhd.verify(CREDS)).toMatchObject({ ok: false, reason: 'unexpected' })
    expect(await onlyDhd.findOriginalShipment(CREDS, 'CMD-1')).toEqual({ status: 'error', code: 'unexpected', parcel: null })
    expect(fake.state.requests).toHaveLength(0)
  })
})
