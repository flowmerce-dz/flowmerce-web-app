// Portail de retour sans compte (lib/services/public-return.ts).
//
// Chaîne réelle : service → adaptateurs des transporteurs → clients HTTP →
// faux serveurs Yalidine, Guepex, Ecotrack, NOEST et MDM derrière `fetch`, et
// chiffrement réel de la sélection. Seuls sont simulés : la base, la lecture
// des identifiants chiffrés, le compteur de tentatives et le journal.

import { randomBytes } from 'node:crypto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from '../delivery/fake-yalidine'
import { createFakeEcotrack, ecotrackOrder, FAKE_ECOTRACK_TOKEN, type FakeActivity } from '../delivery/fake-ecotrack'
import { createFakeNoest, noestOrder, FAKE_NOEST_GUID, FAKE_NOEST_TOKEN } from '../delivery/fake-noest'
import { createFakeMdm, mdmParcel, FAKE_MDM_KEY, FAKE_MDM_STORE } from '../delivery/fake-mdm'

const h = vi.hoisted(() => ({
  vendors:      new Map<string, { id: string; companyName: string; status: string }>(),
  integrations: new Map<string, string[]>(),
  creds:        new Map<string, unknown>(),
  sessionCreate: vi.fn(),
  rateLimit:     vi.fn(),
  log:           { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  env:           { INTEGRATION_ENCRYPTION_KEY: '' },
}))

vi.mock('@/lib/env', () => ({ env: h.env }))
vi.mock('@/lib/logger', () => ({ log: h.log }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.rateLimit }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    vendor: {
      findUnique: vi.fn(async ({ where }: { where: { publicSlug: string } }) => h.vendors.get(where.publicSlug) ?? null),
    },
    deliveryIntegration: {
      findMany: vi.fn(async ({ where }: { where: { vendorId: string } }) =>
        (h.integrations.get(where.vendorId) ?? []).map((provider) => ({ provider }))),
    },
    returnSession: { create: h.sessionCreate },
  },
}))
vi.mock('@/lib/delivery/credentials', () => ({
  getActiveDeliveryCredentials: vi.fn(async (vendorId: string, provider: string) => {
    const c = h.creds.get(`${vendorId}:${provider}`)
    return c ? { ok: true, credentials: c } : { ok: false, reason: 'not_connected' }
  }),
}))

import {
  lookupPortalParcel,
  startPortalReturn,
  findPortalVendor,
  PORTAL_MESSAGES,
  PORTAL_IP_LIMIT,
  PORTAL_TRACKING_LIMIT,
} from '@/lib/services/public-return'
import { resetEcotrackLimiter } from '@/lib/delivery/ecotrack/rate-limit'
import { resetNoestLimiter } from '@/lib/delivery/noest/client'
import { resetMdmLimiter } from '@/lib/delivery/mdm/client'

// ── Données ──────────────────────────────────────────────────────────────────

const SHOP_A = { id: 'v_a', companyName: 'Caba Store', status: 'APPROVED' }
const SHOP_B = { id: 'v_b', companyName: 'Autre Boutique', status: 'APPROVED' }
const YAL_A  = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
// Compte Yalidine du marchand B : routé vers un autre faux serveur.
const YAL_B  = { apiId: 'yal_api_id_B', apiToken: 'yal_token_B_' + 'b'.repeat(30) }
const ECO    = { company: 'anderson', apiToken: FAKE_ECOTRACK_TOKEN, selfValidate: false }
const NOEST  = { apiToken: FAKE_NOEST_TOKEN, userGuid: FAKE_NOEST_GUID }
const MDM    = { apiKey: FAKE_MDM_KEY, storeId: FAKE_MDM_STORE }

const PHONE = '0555123456'
const EMAIL = 'ahmed@exemple.com'
const act = (status: string, date: string): FakeActivity => ({ date, time: '10:00', status })

let yalA: ReturnType<typeof createFakeYalidine>
let yalB: ReturnType<typeof createFakeYalidine>
let eco:  ReturnType<typeof createFakeEcotrack>
let noest: ReturnType<typeof createFakeNoest>
let mdm:   ReturnType<typeof createFakeMdm>

/** `fetch` des transporteurs : chaque hôte vers son faux serveur ; Yalidine B selon son API ID. */
async function routedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input))
  if (url.hostname === 'api.yalidine.app' || url.hostname === 'api.guepex.app') {
    const headers = new Headers(init.headers)
    if (headers.get('x-api-id') === YAL_B.apiId) {
      headers.set('x-api-id', FAKE_API_ID)
      headers.set('x-api-token', FAKE_API_TOKEN)
      return yalB.fetch(input, { ...init, headers })
    }
    return yalA.fetch(input, init)
  }
  if (url.hostname.endsWith('ecotrack.dz')) return eco.fetch(input, init)
  if (url.hostname === 'api.mdm.express') return mdm.fetch(String(input), init)
  return noest.fetch(String(input), init)
}

function connect(vendorId: string, providers: Record<string, unknown>) {
  h.integrations.set(vendorId, Object.keys(providers))
  for (const [p, c] of Object.entries(providers)) h.creds.set(`${vendorId}:${p}`, c)
}

function lookup(over: Partial<{ slug: string; trackingNumber: string; phone: string; email: string; ip: string; carrier: string }> = {}) {
  return lookupPortalParcel({ slug: 'caba-store', trackingNumber: 'yal-ORIG01', phone: PHONE, email: EMAIL, ip: '1.2.3.4', ...over })
}

beforeEach(() => {
  vi.clearAllMocks()
  h.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  h.vendors.clear(); h.integrations.clear(); h.creds.clear()
  h.vendors.set('caba-store', SHOP_A)
  h.vendors.set('autre-boutique', SHOP_B)
  connect('v_a', { YALIDINE: YAL_A })
  connect('v_b', { YALIDINE: YAL_B })
  h.rateLimit.mockResolvedValue(true)
  h.sessionCreate.mockImplementation(async () => ({ id: 'rs_1' }))
  resetEcotrackLimiter()
  resetNoestLimiter()
  resetMdmLimiter()
  yalA  = createFakeYalidine()
  yalB  = createFakeYalidine()
  eco   = createFakeEcotrack({ 'anderson.ecotrack.dz': FAKE_ECOTRACK_TOKEN })
  noest = createFakeNoest()
  mdm   = createFakeMdm()
  vi.stubGlobal('fetch', vi.fn(routedFetch))
})
afterEach(() => vi.unstubAllGlobals())

// ── Marchand ─────────────────────────────────────────────────────────────────

describe('marchand du portail', () => {
  it('slug inconnu ou mal formé → not_found (404 de la page)', async () => {
    expect(await findPortalVendor('inconnue')).toEqual({ status: 'not_found' })
    expect(await findPortalVendor('../admin')).toEqual({ status: 'not_found' })
    const r = await lookup({ slug: 'inconnue' })
    expect(r).toMatchObject({ ok: false, code: 'VENDOR_NOT_FOUND' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['PENDING', 'DOCUMENTS_REQUESTED', 'REJECTED'])('marchand %s → fermé, aucun transporteur appelé', async (status) => {
    h.vendors.set('caba-store', { ...SHOP_A, status })
    expect(await findPortalVendor('caba-store')).toEqual({ status: 'closed', companyName: 'Caba Store' })
    const r = await lookup()
    expect(r).toEqual({ ok: false, code: 'CLOSED', message: PORTAL_MESSAGES.CLOSED })
    expect(fetch).not.toHaveBeenCalled()
    expect(h.rateLimit).not.toHaveBeenCalled()
  })

  it('marchand sans transporteur capable de lire un n° de suivi (Zimou) → fermé', async () => {
    connect('v_a', { ZIMOU: { token: 'y' } })
    expect(await findPortalVendor('caba-store')).toMatchObject({ status: 'closed' })
  })

  it('ZR Express sait lire un n° de suivi : marchand ouvert', async () => {
    connect('v_a', { ZR_EXPRESS: { apiKey: 'x' }, ZIMOU: { token: 'y' } })
    expect(await findPortalVendor('caba-store')).toMatchObject({ status: 'open', providers: ['ZR_EXPRESS'] })
  })
})

// ── Recherche du colis ───────────────────────────────────────────────────────

describe('recherche du colis', () => {
  it('suivi inconnu → message générique', async () => {
    const r = await lookup({ trackingNumber: 'yal-INCONNU' })
    expect(r).toEqual({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
  })

  it('suivi d’un autre marchand → même message générique (identifiants de CE marchand seulement)', async () => {
    yalB.state.parcels.push(yalParcel({ tracking: 'yal-DEB', order_id: 'CMD-B' }))
    // Le colis existe chez le marchand B…
    expect(await lookup({ slug: 'autre-boutique', trackingNumber: 'yal-DEB' })).toMatchObject({ ok: true })
    // …mais le portail du marchand A ne le trouve pas, avec le même message.
    const r = await lookup({ trackingNumber: 'yal-DEB' })
    expect(r).toEqual({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
    expect(yalA.state.requests.every((q) => q.headers.get('x-api-id') === FAKE_API_ID)).toBe(true)
  })

  it('téléphone faux → même message générique, avant toute information de livraison', async () => {
    connect('v_a', { ECOTRACK: ECO })
    const o = ecotrackOrder({ reference: 'CMD-7', phone: '0661000000', status: 'en_livraison' })
    eco.state.orders.push(o)
    eco.state.activity[o.tracking] = [act('en_livraison', '2026-12-04')]
    const r = await lookup({ trackingNumber: o.tracking })
    // Pas « non livré » : le colis d'un autre client ne révèle rien.
    expect(r).toEqual({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
    // Contre-épreuve : avec le bon téléphone, le même colis est bien lu (non livré).
    expect(await lookup({ trackingNumber: o.tracking, phone: '0661000000' }))
      .toMatchObject({ ok: false, code: 'NOT_DELIVERED' })
  })

  it('téléphone au format différent (+213, espaces, tirets) → accepté et vérifié', async () => {
    connect('v_a', { NOEST })
    noest.state.orders.push(noestOrder({ tracking: 'NSTOK', reference: 'CMD-9', phone: '0555123456' },
      [{ event_key: 'livred', date: '2026-12-06 10:00:00', event: 'Livré' }]))
    for (const phone of ['+213 555 12 34 56', '00213-555-123-456', '0555 12 34 56']) {
      const r = await lookup({ trackingNumber: 'NSTOK', phone })
      expect(r).toMatchObject({ ok: true, products: ['Nike Air Max 42'] })
    }
    const r = await lookup({ trackingNumber: 'NSTOK' })
    if (!r.ok) throw new Error('attendu ok')
    await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: '1.2.3.4' })
    expect(h.sessionCreate.mock.calls[0][0].data).toMatchObject({ customerPhoneVerified: true, deliveryProvider: 'NOEST', orderId: 'CMD-9' })
  })

  it('colis non livré → message clair, sans détail interne', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'yal-ENCOURS', last_status: 'En livraison' }))
    const r = await lookup({ trackingNumber: 'yal-ENCOURS' })
    expect(r).toEqual({ ok: false, code: 'NOT_DELIVERED', message: PORTAL_MESSAGES.NOT_DELIVERED })
    expect(PORTAL_MESSAGES.NOT_DELIVERED).not.toMatch(/En livraison|Yalidine|statut/i)
  })

  it('colis retourné → même message que non livré', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'yal-RET', last_status: 'Retourné au vendeur' }))
    expect(await lookup({ trackingNumber: 'yal-RET' })).toMatchObject({ ok: false, code: 'NOT_DELIVERED' })
  })

  it('colis annexe d’échange Yalidine → introuvable', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'yal-ECH', is_exchange: true }))
    expect(await lookup({ trackingNumber: 'yal-ECH' })).toMatchObject({ ok: false, code: 'NOT_FOUND' })
  })

  it('transporteur injoignable → « indisponible », jamais « introuvable »', async () => {
    yalA.state.queue.push({ kind: 'network' })
    expect(await lookup()).toEqual({ ok: false, code: 'UNAVAILABLE', message: PORTAL_MESSAGES.UNAVAILABLE })
  })

  it('plusieurs transporteurs : tous interrogés, celui qui trouve est retenu', async () => {
    connect('v_a', { YALIDINE: YAL_A, ECOTRACK: ECO })
    const o = ecotrackOrder({ reference: 'CMD-E', phone: PHONE })
    eco.state.orders.push(o)
    eco.state.activity[o.tracking] = [act('livred', '2026-12-04')]
    const r = await lookup({ trackingNumber: o.tracking })
    expect(r).toMatchObject({ ok: true })
    expect(yalA.state.requests.length).toBeGreaterThan(0) // Yalidine interrogé aussi, sans résultat
  })

  it('champs invalides → erreurs par champ, aucune tentative consommée', async () => {
    const r = await lookup({ trackingNumber: 'a', phone: '12', email: 'pas-un-email' })
    expect(r).toMatchObject({ ok: false, code: 'INVALID' })
    if (r.ok) return
    expect(Object.keys(r.fieldErrors ?? {}).sort()).toEqual(['email', 'phone', 'trackingNumber'])
    expect(h.rateLimit).not.toHaveBeenCalled()
  })

  it('email obligatoire', async () => {
    const r = await lookup({ email: '' })
    expect(r).toMatchObject({ ok: false, code: 'INVALID', fieldErrors: { email: expect.any(String) } })
  })
})

// ── Journal d'une réponse inattendue ─────────────────────────────────────────
//
// Le classement ne change pas (toujours « indisponible ») ; seul le journal
// gagne le statut HTTP, la valeur de `success` et le message tronqué.

describe('journal public_return.carrier_error', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  /** Réponse imposée pour les hôtes `match` ; les autres vont aux faux serveurs. */
  function respond(match: (host: string) => boolean, make: () => Response) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      match(new URL(String(input)).hostname) ? make() : routedFetch(input, init)))
  }
  const isNoest = (host: string) => host === 'app.noest-dz.com'
  const carrierError = () => h.log.warn.mock.calls.find((c) => c[0] === 'public_return.carrier_error')?.[1]

  it('NOEST, HTTP 200 et success: false : « indisponible » comme avant, journal enrichi sans secret ni téléphone', async () => {
    connect('v_a', { NOEST })
    respond(isNoest, () => json(200, {
      success: false,
      message: `Erreur pour ${FAKE_NOEST_TOKEN} / ${FAKE_NOEST_GUID} au ${PHONE} (+213 555 12 34 56)`,
    }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toEqual({ ok: false, code: 'UNAVAILABLE', message: PORTAL_MESSAGES.UNAVAILABLE })
    const ctx = carrierError()
    expect(ctx).toMatchObject({ provider: 'NOEST', code: 'unexpected', httpStatus: 200, success: false })
    expect(ctx.message).toContain('Erreur pour')
    const logged = JSON.stringify(ctx)
    for (const secret of [FAKE_NOEST_TOKEN, FAKE_NOEST_GUID, PHONE, '555 12 34 56']) expect(logged).not.toContain(secret)
  })

  it('NOEST, 4xx au long message : message tronqué à 200 caractères, success absent', async () => {
    connect('v_a', { NOEST })
    respond(isNoest, () => json(422, { message: 'x'.repeat(500), errors: { trackings: ['secret-ou-pas'] } }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    const ctx = carrierError()
    expect(ctx).toMatchObject({ provider: 'NOEST', code: 'unexpected', httpStatus: 422, success: 'absent' })
    expect(ctx.message.length).toBeLessThanOrEqual(200)
    // Le corps complet n'est jamais journalisé.
    expect(JSON.stringify(ctx)).not.toContain('secret-ou-pas')
  })

  it('NOEST, corps illisible : success « unreadable », aucun message', async () => {
    connect('v_a', { NOEST })
    respond(isNoest, () => new Response('<html>erreur</html>', { status: 200 }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    expect(carrierError()).toMatchObject({ code: 'unexpected', httpStatus: 200, success: 'unreadable', message: null })
  })

  it('NOEST « Trackings non trouvés » (doc p.26, HTTP 200) : introuvable, comme avant, sans journal d’erreur', async () => {
    connect('v_a', { NOEST })
    respond(isNoest, () => json(200, { message: 'Trackings non trouvés' }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(carrierError()).toBeUndefined()
  })

  it.each([
    ['Trackings non trouvés'],
    ['TRACKINGS NON TROUVES'],
    ['Erreur : trackings non trouvés.'],
  ])('NOEST, 404 « %s » : introuvable, sans journal d’erreur', async (message) => {
    connect('v_a', { NOEST })
    respond(isNoest, () => json(404, { message }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
    expect(carrierError()).toBeUndefined()
  })

  it.each([
    ['autre message', () => json(404, { message: 'Route introuvable' })],
    ['sans message',  () => json(404, {})],
    ['corps HTML',    () => new Response('<html>Not Found</html>', { status: 404 })],
  ] as const)('NOEST, 404 %s : « indisponible », journal détaillé', async (_l, make) => {
    connect('v_a', { NOEST })
    respond(isNoest, make)

    expect(await lookup({ trackingNumber: 'TEST123' })).toEqual({ ok: false, code: 'UNAVAILABLE', message: PORTAL_MESSAGES.UNAVAILABLE })
    expect(carrierError()).toMatchObject({ provider: 'NOEST', code: 'unexpected', httpStatus: 404 })
  })

  it('NOEST, 500 avec « Trackings non trouvés » : « indisponible », jamais introuvable', async () => {
    connect('v_a', { NOEST })
    respond(isNoest, () => json(500, { message: 'Trackings non trouvés' }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    expect(carrierError()).toEqual({ vendorId: 'v_a', provider: 'NOEST', code: 'unreachable' })
  })

  it('NOEST, 429 avec « Trackings non trouvés » : quota, classement inchangé', async () => {
    connect('v_a', { NOEST })
    respond(isNoest, () => json(429, { message: 'Trackings non trouvés' }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    expect(carrierError()).toEqual({ vendorId: 'v_a', provider: 'NOEST', code: 'rate_limited' })
  })

  it.each([
    ['token refusé (401)', 401, 'unauthorized'],
    ['panne (503)',        503, 'unreachable'],
  ] as const)('NOEST, %s : « indisponible », code seul au journal', async (_l, status, code) => {
    connect('v_a', { NOEST })
    respond(isNoest, () => json(status, { message: 'peu importe' }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    expect(carrierError()).toEqual({ vendorId: 'v_a', provider: 'NOEST', code })
  })

  it.each([
    ['YALIDINE', 'api.yalidine.app'],
    ['GUEPEX',   'api.guepex.app'],
  ] as const)('%s, 4xx inattendu : même journal, sans le token ni l’API ID', async (provider, host) => {
    connect('v_a', { [provider]: YAL_A })
    respond((h) => h === host, () => json(400, { message: `Requête refusée ${FAKE_API_TOKEN} ${FAKE_API_ID}` }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    const ctx = carrierError()
    expect(ctx).toMatchObject({ provider, code: 'unexpected', httpStatus: 400, success: 'absent' })
    expect(ctx.message).toContain('Requête refusée')
    expect(JSON.stringify(ctx)).not.toContain(FAKE_API_TOKEN)
    expect(JSON.stringify(ctx)).not.toContain(FAKE_API_ID)
  })

  it('YALIDINE, 404 : introuvable, comme avant', async () => {
    respond((h) => h === 'api.yalidine.app', () => json(404, { message: 'Not found' }))
    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(carrierError()).toBeUndefined()
  })

  it('ECOTRACK, HTTP 200 et success: false : même journal, sans le token', async () => {
    connect('v_a', { ECOTRACK: ECO })
    respond((h) => h.endsWith('ecotrack.dz'), () => json(200, { success: false, message: `Refus ${FAKE_ECOTRACK_TOKEN}` }))

    expect(await lookup({ trackingNumber: 'TEST123' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    const ctx = carrierError()
    expect(ctx).toMatchObject({ provider: 'ECOTRACK', code: 'unexpected', httpStatus: 200, success: false })
    expect(JSON.stringify(ctx)).not.toContain(FAKE_ECOTRACK_TOKEN)
  })
})

// ── Téléphone masqué ─────────────────────────────────────────────────────────

describe('transporteur à téléphone masqué', () => {
  it.each([
    ['YALIDINE', 'api.yalidine.app'],
    ['GUEPEX',   'api.guepex.app'],
  ])('%s : demande acceptée, « téléphone non vérifié » enregistré sur la session', async (provider, host) => {
    connect('v_a', { [provider]: YAL_A })
    yalA.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42', product_list: 'Robe longue' }))
    // N'importe quel téléphone : le colis n'en fournit pas.
    const r = await lookup({ phone: '0770 00 00 00' })
    expect(r).toMatchObject({ ok: true, products: ['Robe longue'] })
    expect(yalA.state.requests[0].url.hostname).toBe(host)
    if (!r.ok) return

    const s = await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: '1.2.3.4' })
    expect(s).toMatchObject({ ok: true, token: expect.stringMatching(/^ret_/) })
    expect(h.sessionCreate.mock.calls[0][0].data).toMatchObject({
      customerPhoneVerified: false,
      deliveryProvider:      provider,
      trackingNumber:        'yal-ORIG01',
      orderId:               'CMD-42',
    })
  })
})

// ── Limites de tentatives ────────────────────────────────────────────────────

describe('limites de tentatives', () => {
  it('par IP puis par n° de suivi, avant tout appel au transporteur', async () => {
    await lookup({ trackingNumber: 'YAL-Orig01 ' })
    expect(h.rateLimit).toHaveBeenNthCalledWith(1, 'portal-lookup:ip:1.2.3.4', PORTAL_IP_LIMIT.max, PORTAL_IP_LIMIT.windowMs)
    expect(h.rateLimit).toHaveBeenNthCalledWith(2, 'portal-lookup:tracking:yal-orig01', PORTAL_TRACKING_LIMIT.max, PORTAL_TRACKING_LIMIT.windowMs)
  })

  it('limite IP atteinte → 429 métier, transporteur non appelé', async () => {
    h.rateLimit.mockResolvedValueOnce(false)
    expect(await lookup()).toEqual({ ok: false, code: 'RATE_LIMITED', message: PORTAL_MESSAGES.RATE_LIMITED })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('limite par n° de suivi atteinte (depuis une autre IP) → refus, transporteur non appelé', async () => {
    h.rateLimit.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await lookup({ ip: '9.9.9.9' })).toMatchObject({ ok: false, code: 'RATE_LIMITED' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ouverture de session limitée par IP', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01' }))
    const r = await lookup()
    if (!r.ok) throw new Error('attendu ok')
    h.rateLimit.mockResolvedValueOnce(false)
    expect(await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: '1.2.3.4' }))
      .toMatchObject({ ok: false, code: 'RATE_LIMITED' })
    expect(h.sessionCreate).not.toHaveBeenCalled()
  })
})

// ── Données personnelles ─────────────────────────────────────────────────────

describe('liste de produits', () => {
  it('aucune donnée personnelle : ni nom, ni adresse, ni téléphone, ni prix du client', async () => {
    connect('v_a', { ECOTRACK: ECO })
    const o = ecotrackOrder({
      reference: 'CMD-P', client: 'Ahmed Benali', phone: PHONE, phone_2: '0661987654',
      adresse: '12 rue des Oliviers', commune: 'Bir Mourad Raïs', montant: 8900, products: 'Nike Air Max 42',
    })
    eco.state.orders.push(o)
    eco.state.activity[o.tracking] = [act('livred', '2026-12-04')]

    const r = await lookup({ trackingNumber: o.tracking })
    expect(r).toMatchObject({ ok: true, products: ['Nike Air Max 42'] })
    if (!r.ok) return
    expect(Object.keys(r).sort()).toEqual(['ok', 'products', 'selection'])
    // La sélection est chiffrée : rien de lisible dans ce que reçoit le navigateur.
    const sent = JSON.stringify(r)
    for (const pii of ['Ahmed', 'Benali', '12 rue des Oliviers', 'Bir Mourad', '0555123456', '0661987654', '8900', 'CMD-P']) {
      expect(sent).not.toContain(pii)
    }
    // Ni dans les journaux (ni n° de suivi, ni téléphone, ni email).
    const logged = JSON.stringify([h.log.info.mock.calls, h.log.warn.mock.calls])
    for (const s of [o.tracking, PHONE, EMAIL, 'Ahmed']) expect(logged).not.toContain(s)
  })

  it('nom de produit avec balises : nettoyé', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', product_list: '<b>Sac</b> cuir' }))
    expect(await lookup()).toMatchObject({ ok: true, products: ['bSac/b cuir'] })
  })

  it('transporteur sans description du contenu → le colis entier comme seul choix', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'yal-ORIG01', product_list: null }))
    expect(await lookup()).toMatchObject({ ok: true, products: ['Colis yal-ORIG01'] })
  })
})

// ── Session ──────────────────────────────────────────────────────────────────

describe('session de retour', () => {
  async function found(parcel = yalParcel({ tracking: 'yal-ORIG01', order_id: 'CMD-42', product_list: 'Robe longue' })) {
    yalA.state.parcels.push(parcel)
    const r = await lookup()
    if (!r.ok) throw new Error('attendu ok')
    return r
  }

  it('créée sans clé API, liée au marchand, pré-remplie avec le produit choisi et l’email', async () => {
    const r = await found()
    const s = await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: '1.2.3.4' })
    expect(s.ok).toBe(true)
    const data = h.sessionCreate.mock.calls[0][0].data
    expect(data).toMatchObject({
      merchantId:    'v_a',
      orderId:       'CMD-42',
      customerEmail: EMAIL,
      customerName:  '',
      customerPhone: PHONE,
      productName:   'Robe longue',
      shopName:      'Caba Store',
    })
    expect(data).not.toHaveProperty('vendorId')
    expect(data.token).toBe((s as { token: string }).token)
    expect(data.expiresAt.getTime()).toBeGreaterThan(Date.now() + 71 * 3600_000)
  })

  it('colis sans n° de commande chez le transporteur → le n° de suivi sert de n° de commande', async () => {
    const r = await found(yalParcel({ tracking: 'yal-ORIG01', order_id: null as unknown as string }))
    await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: '1.2.3.4' })
    expect(h.sessionCreate.mock.calls[0][0].data.orderId).toBe('yal-ORIG01')
  })

  it('sélection d’un autre marchand, altérée ou expirée → EXPIRED, rien n’est créé', async () => {
    const r = await found()
    expect(await startPortalReturn({ slug: 'autre-boutique', selection: r.selection, productIndex: 0, ip: 'x' }))
      .toMatchObject({ ok: false, code: 'EXPIRED' })
    expect(await startPortalReturn({ slug: 'caba-store', selection: r.selection.slice(0, -4) + 'AAAA', productIndex: 0, ip: 'x' }))
      .toMatchObject({ ok: false, code: 'EXPIRED' })
    vi.useFakeTimers({ now: Date.now() + 16 * 60_000 })
    try {
      expect(await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: 'x' }))
        .toMatchObject({ ok: false, code: 'EXPIRED' })
    } finally {
      vi.useRealTimers()
    }
    expect(h.sessionCreate).not.toHaveBeenCalled()
  })

  it('produit hors liste → INVALID', async () => {
    const r = await found()
    for (const productIndex of [-1, 1, 0.5, NaN]) {
      expect(await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex, ip: 'x' }))
        .toMatchObject({ ok: false, code: 'INVALID' })
    }
    expect(h.sessionCreate).not.toHaveBeenCalled()
  })

  it('marchand bloqué entre les deux étapes → CLOSED', async () => {
    const r = await found()
    h.vendors.set('caba-store', { ...SHOP_A, status: 'REJECTED' })
    expect(await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: 'x' }))
      .toMatchObject({ ok: false, code: 'CLOSED' })
    expect(h.sessionCreate).not.toHaveBeenCalled()
  })
})

// ── MDM Express ──────────────────────────────────────────────────────────────

describe('portail : MDM Express', () => {
  beforeEach(() => connect('v_a', { MDM }))

  it('colis livré de la boutique connectée : trouvé, téléphone (+213) = 05…, n° de suivi comme n° de commande', async () => {
    const p = mdmParcel({ products: [
      { trackingId: 'PRD-TESTA', name: 'Nike Air Max 42', quantity: 1 },
      { trackingId: 'PRD-TESTB', name: 'Casquette rouge', quantity: 2 },
    ] })
    mdm.state.parcels.push(p)
    for (const phone of [PHONE, '+213 555 12 34 56']) {
      expect(await lookup({ trackingNumber: p.trackingId, phone })).toMatchObject({ ok: true, products: ['Nike Air Max 42', 'Casquette rouge'] })
    }
    const r = await lookup({ trackingNumber: p.trackingId })
    if (!r.ok) throw new Error('attendu ok')
    const sent = JSON.stringify(r)
    for (const pii of ['Ahmed', 'Benali', '12 rue des Oliviers', '555123456', FAKE_MDM_STORE]) expect(sent).not.toContain(pii)
    await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 1, ip: '1.2.3.4' })
    expect(h.sessionCreate.mock.calls[0][0].data).toMatchObject({
      customerPhoneVerified: true, deliveryProvider: 'MDM', orderId: p.trackingId, productName: 'Casquette rouge',
    })
    expect(mdm.state.requests.every((q) => q.method === 'GET' && q.headers.get('x-api-key') === FAKE_MDM_KEY)).toBe(true)
    const logged = JSON.stringify([h.log.info.mock.calls, h.log.warn.mock.calls, h.log.error.mock.calls])
    for (const s of [FAKE_MDM_KEY, PHONE, 'Benali', p.trackingId]) expect(logged).not.toContain(s)
  })

  it('livré puis remboursement créé (`refunded-partially`) : toujours trouvé', async () => {
    const p = mdmParcel({ history: [
      { status: 'delivered', date: '2026-12-06T14:00:00.000Z' },
      { status: 'refunded-partially', date: '2026-12-08T10:00:00.000Z' },
    ] })
    mdm.state.parcels.push(p)
    expect(await lookup({ trackingNumber: p.trackingId })).toMatchObject({ ok: true })
  })

  it('colis d’une autre boutique, `REF-…`, inconnu ou téléphone faux : même message générique', async () => {
    const other = mdmParcel({ store: { trackingId: 'STR-TESTLY01', name: 'Boutique Libye', logoId: null } })
    const ref = { ...mdmParcel({ type: 'refund', history: [{ status: 'refund-pending', date: '2026-12-08T10:00:00.000Z' }] }), trackingId: 'REF-TESTP1' }
    const mine = mdmParcel()
    mdm.state.parcels.push(other, ref, mine)
    for (const trackingNumber of [other.trackingId, 'REF-TESTP1', 'DLV-INCONNU']) {
      expect(await lookup({ trackingNumber })).toEqual({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
    }
    expect(await lookup({ trackingNumber: mine.trackingId, phone: '0661000000' }))
      .toEqual({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
  })

  it('pas encore livré : NOT_DELIVERED ; MDM injoignable : UNAVAILABLE', async () => {
    const p = mdmParcel({ history: [{ status: 'out-for-delivery', date: '2026-12-06T09:00:00.000Z' }] })
    mdm.state.parcels.push(p)
    expect(await lookup({ trackingNumber: p.trackingId })).toMatchObject({ ok: false, code: 'NOT_DELIVERED' })
    mdm.program(`GET /api/v2/shipping/parcels/${p.trackingId}`, { status: 503, body: {} })
    expect(await lookup({ trackingNumber: p.trackingId })).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
  })
})

// ── Plusieurs transporteurs ──────────────────────────────────────────────────

describe('portail : plusieurs transporteurs', () => {
  beforeEach(() => connect('v_a', { YALIDINE: YAL_A, ECOTRACK: ECO, MDM }))

  /** Colis Ecotrack livré sous ce n° de suivi, au téléphone donné. */
  function ecoDelivered(tracking: string, phone: string, reference = 'CMD-ECO') {
    const o = ecotrackOrder({ tracking, reference, phone })
    eco.state.orders.push(o)
    eco.state.activity[o.tracking] = [act('livred', '2026-12-04')]
    return o
  }

  it('colis MDM : trouvé, une seule tentative comptée (par IP et par n° de suivi)', async () => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    expect(await lookup({ trackingNumber: p.trackingId })).toMatchObject({ ok: true, products: ['Nike Air Max 42'] })
    expect(h.rateLimit).toHaveBeenCalledTimes(2)
    expect(h.rateLimit.mock.calls.map((c) => c[0])).toEqual([
      'portal-lookup:ip:1.2.3.4',
      `portal-lookup:tracking:${p.trackingId.toLowerCase()}`,
    ])
  })

  it('société indiquée correcte : les autres ne sont pas appelés', async () => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    expect(await lookup({ trackingNumber: p.trackingId, carrier: 'MDM' })).toMatchObject({ ok: true })
    expect(yalA.state.requests).toHaveLength(0)
    expect(eco.state.requests).toHaveLength(0)
  })

  it.each([
    ['fausse',      'YALIDINE'],
    ['inconnue',    'DHL'],
    ['non interrogée (ZR)', 'ZR_EXPRESS'],
  ])('société indiquée %s : colis quand même trouvé, sans erreur', async (_l, carrier) => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    expect(await lookup({ trackingNumber: p.trackingId, carrier })).toMatchObject({ ok: true })
  })

  it('même n° chez deux transporteurs : celui au téléphone correspondant, avant le téléphone masqué', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'DUP-TRK1', order_id: 'CMD-YAL', product_list: 'Sac Yalidine' }))
    ecoDelivered('DUP-TRK1', PHONE)
    const r = await lookup({ trackingNumber: 'DUP-TRK1' })
    expect(r).toMatchObject({ ok: true })
    if (!r.ok) return
    await startPortalReturn({ slug: 'caba-store', selection: r.selection, productIndex: 0, ip: '1.2.3.4' })
    expect(h.sessionCreate.mock.calls[0][0].data).toMatchObject({ deliveryProvider: 'ECOTRACK', customerPhoneVerified: true })
  })

  it('même n°, téléphone lisible et différent chez l’un : le téléphone masqué est retenu', async () => {
    yalA.state.parcels.push(yalParcel({ tracking: 'DUP-TRK2', order_id: 'CMD-YAL', product_list: 'Sac Yalidine' }))
    ecoDelivered('DUP-TRK2', '0661000000')
    const r = await lookup({ trackingNumber: 'DUP-TRK2' })
    expect(r).toMatchObject({ ok: true, products: ['Sac Yalidine'] })
  })

  it('même n°, tous les téléphones lisibles et différents : réponse générique', async () => {
    connect('v_a', { ECOTRACK: ECO, NOEST })
    ecoDelivered('DUPTRK3', '0661000000')
    noest.state.orders.push(noestOrder({ tracking: 'DUPTRK3', reference: 'CMD-N', phone: '0770000000' },
      [{ event_key: 'livred', date: '2026-12-06 10:00:00', event: 'Livré' }]))
    expect(await lookup({ trackingNumber: 'DUPTRK3' })).toEqual({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
  })

  it('personne ne trouve et l’un est en erreur : « indisponible »', async () => {
    yalA.state.queue.push({ kind: 'network' })
    expect(await lookup({ trackingNumber: 'DLV-INCONNU' })).toEqual({ ok: false, code: 'UNAVAILABLE', message: PORTAL_MESSAGES.UNAVAILABLE })
  })

  it('personne ne trouve, sans erreur : message générique inchangé', async () => {
    expect(await lookup({ trackingNumber: 'DLV-INCONNU' })).toEqual({ ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND })
  })

  it('téléphone faux chez l’un, l’autre en erreur : « indisponible », comme si rien n’était trouvé (rien n’est révélé)', async () => {
    ecoDelivered('DUP-TRK4', '0661000000')
    yalA.state.queue.push({ kind: 'network' })
    expect(await lookup({ trackingNumber: 'DUP-TRK4' })).toEqual({ ok: false, code: 'UNAVAILABLE', message: PORTAL_MESSAGES.UNAVAILABLE })
  })

  it('Zimou reste exclu de la recherche', async () => {
    connect('v_a', { ZIMOU: { token: 'y' }, MDM })
    expect(await findPortalVendor('caba-store')).toMatchObject({ status: 'open', providers: ['MDM'] })
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    expect(await lookup({ trackingNumber: p.trackingId })).toMatchObject({ ok: true })
    const hosts = vi.mocked(fetch).mock.calls.map((c) => new URL(String(c[0])).hostname)
    expect(hosts.every((host) => host === 'api.mdm.express')).toBe(true)
  })

  it('aucun n° de suivi, téléphone ni e-mail au journal', async () => {
    const p = mdmParcel()
    mdm.state.parcels.push(p)
    yalA.state.queue.push({ kind: 'network' })
    await lookup({ trackingNumber: p.trackingId, carrier: 'YALIDINE' })
    const logged = JSON.stringify([h.log.info.mock.calls, h.log.warn.mock.calls, h.log.error.mock.calls])
    for (const s of [p.trackingId, PHONE, EMAIL, '555123456', FAKE_MDM_KEY]) expect(logged).not.toContain(s)
  })
})
