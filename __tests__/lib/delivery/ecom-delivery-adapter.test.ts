// E-com Delivery : adaptateur dédié, de bout en bout avec le code métier
// commun. Jamais d'appel réseau : `fetch` est remplacé par le faux serveur
// (fake-ecom-delivery.ts) ; la base est en mémoire (fake-db.ts).

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeEcom, ecomParcel, FAKE_ECOM_KEY, FAKE_ECOM_TOKEN, step, type FakeEcomParcel } from './fake-ecom-delivery'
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

import { ecomDeliveryAdapter, ECOM_PENDING_LABEL, EcomCredentialsSchema } from '@/lib/delivery/ecom-delivery/adapter'
import { ECOM_API_BASE, EcomError, ecomRequest, resetEcomLimiter } from '@/lib/delivery/ecom-delivery/client'
import { parseEcomDate } from '@/lib/delivery/ecom-delivery/dates'
import { ecomPhone, ecomReference } from '@/lib/delivery/ecom-delivery/operations'
import { ecomStatePhase } from '@/lib/delivery/ecom-delivery/states'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { CARRIER_API_SUMMARIES, DELIVERY_DOCS } from '@/lib/delivery/docs'
import { AVAILABLE_DELIVERY_PROVIDER_KEYS, DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import { communeRequired, type DeliveryModeChoice } from '@/lib/delivery/types'
import {
  availableActions,
  confirmManualStep,
  createOperation,
  prepareOperation,
  type CreateOperationInput,
} from '@/lib/delivery/operations'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { refreshClaimParcels } from '@/lib/delivery/parcel-polling'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'
import { DELIVERY_FORM_FIELDS } from '@/components/delivery/forms'

const CREDS   = { apiKey: FAKE_ECOM_KEY, apiToken: FAKE_ECOM_TOKEN, selfConfirm: false }
const SELF    = { ...CREDS, selfConfirm: true }
const AUTH    = { apiKey: FAKE_ECOM_KEY, apiToken: FAKE_ECOM_TOKEN }
const VENDOR  = 'vendorE'
const CLAIM   = 'clm_0000000000000000ecom'
const PHONE   = '0555123456'
const ADDRESS = '12 rue des Oliviers'
const RECIPIENT = { firstName: 'Ahmed', lastName: 'Benali', phone: PHONE, address: ADDRESS }
let fake: ReturnType<typeof createFakeEcom>

const paths = () => fake.state.requests.map((r) => `${r.method} ${r.url.pathname.replace('/api_v2/', '')}`)
const creates = () => paths().filter((p) => p === 'POST colis').length

/** Toutes les requêtes vers la base fixe, les deux en-têtes, jamais de secret dans l'URL. */
function expectOnlyEcom() {
  expect(fake.state.requests.length).toBeGreaterThan(0)
  for (const r of fake.state.requests) {
    expect(r.url.toString().startsWith(ECOM_API_BASE)).toBe(true)
    expect(r.headers.get('x-api-key')).toBe(FAKE_ECOM_KEY)
    expect(r.headers.get('x-api-token')).toBe(FAKE_ECOM_TOKEN)
    expect(r.url.toString()).not.toContain(FAKE_ECOM_KEY)
    expect(r.url.toString()).not.toContain(FAKE_ECOM_TOKEN)
  }
}

/** Aucun journal ne contient la KEY, le Token, un téléphone ou une adresse. */
function expectCleanLogs() {
  const logged = JSON.stringify([h.mockLog.info.mock.calls, h.mockLog.warn.mock.calls, h.mockLog.error.mock.calls])
  for (const secret of [FAKE_ECOM_KEY, FAKE_ECOM_TOKEN, PHONE, ADDRESS]) expect(logged).not.toContain(secret)
}

function connect(creds = CREDS) {
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'ECOM_DELIVERY' ? { ok: true, credentials: creds } : { ok: false, reason: 'not_connected' })
}

beforeEach(() => {
  vi.clearAllMocks()
  resetEcomLimiter()
  h.db = createFakeDb()
  fake = createFakeEcom()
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
  it('catalogue, adaptateur, documentation', () => {
    expect(DELIVERY_PROVIDERS.ECOM_DELIVERY).toMatchObject({
      label: 'E-com Delivery', available: true, logo: { src: '/logos/carriers/ecom-delivery.svg' },
    })
    expect(AVAILABLE_DELIVERY_PROVIDER_KEYS).toContain('ECOM_DELIVERY')
    expect(DELIVERY_ADAPTERS.ECOM_DELIVERY).toBe(ecomDeliveryAdapter)
    expect(CARRIER_API_SUMMARIES.ECOM_DELIVERY).toMatchObject({ baseUrl: ECOM_API_BASE, tracking: 'polling', docs: ['ecom-delivery-api'] })
    expect(DELIVERY_DOCS['ecom-delivery-api']).toMatchObject({ file: 'ecom-delivery-api.md' })
  })

  it('capacités : remboursement et récupération à réparer sont des étapes manuelles', () => {
    expect({ ...ecomDeliveryAdapter.capabilities }).toEqual({
      verifyShipment: true, exchange: true, refund: false, repairPickup: false,
      resend: true, autoWebhook: false, polling: true,
    })
    expect(ecomDeliveryAdapter.manualSteps).toEqual({ REFUND: 'REFUND_PAID', REPAIR_PICKUP: 'PRODUCT_RECEIVED' })
    expect(ecomDeliveryAdapter.parcelManualSteps).toEqual({ EXCHANGE: 'PRODUCT_RECEIVED' })
    expect(ecomDeliveryAdapter.webhook).toBeUndefined()
    expect(ecomDeliveryAdapter.historyBatchSize).toBe(40)
  })

  it('identifiants : KEY et Token requis, case décochée par défaut', () => {
    expect(EcomCredentialsSchema.parse({ apiKey: ' k ', apiToken: ' t ' })).toEqual({ apiKey: 'k', apiToken: 't', selfConfirm: false })
    expect(EcomCredentialsSchema.parse({ apiKey: 'k', apiToken: 't', selfConfirm: 'on' }).selfConfirm).toBe(true)
    expect(EcomCredentialsSchema.safeParse({ apiKey: '', apiToken: 't' }).success).toBe(false)
    expect(EcomCredentialsSchema.safeParse({ apiKey: 'k' }).success).toBe(false)
    // Saut de ligne : impossible dans un en-tête HTTP.
    expect(EcomCredentialsSchema.safeParse({ apiKey: 'k\nX-Autre: 1', apiToken: 't' }).success).toBe(false)
  })

  it('formulaire : mêmes champs que les identifiants attendus, secrets jamais en clair, case décochée', () => {
    const html = renderToStaticMarkup(createElement(DELIVERY_FORM_FIELDS.ECOM_DELIVERY, { idPrefix: 'x', disabled: false }))
    const inputs = html.match(/<input[^>]*>/g)!
    expect(inputs.map((i) => i.match(/name="([^"]+)"/)![1])).toEqual(Object.keys(EcomCredentialsSchema.shape))
    expect(inputs.map((i) => i.match(/type="([^"]+)"/)![1])).toEqual(['password', 'password', 'checkbox'])
    expect(html).not.toContain('checked')
  })

  it('affichage : secrets masqués', () => {
    const shown = JSON.stringify(ecomDeliveryAdapter.display(CREDS))
    expect(shown).not.toContain(FAKE_ECOM_KEY)
    expect(shown).not.toContain(FAKE_ECOM_TOKEN)
    expect(shown).toContain('Automatique')
    expect(JSON.stringify(ecomDeliveryAdapter.display(SELF))).toContain('Par vous')
  })
})

// ── Connexion (GET /test) ────────────────────────────────────────────────────

describe('connexion', () => {
  it('GET /test : nom du compte', async () => {
    expect(await ecomDeliveryAdapter.verify(CREDS)).toEqual({ ok: true, accountName: 'Ma Boutique' })
    expect(paths()).toEqual(['GET test'])
    expectOnlyEcom()
  })

  it.each([
    ['Token refusé',              { status: 401, body: { error: { code: 'api_non_autorise', message: 'non' } } }, 'invalid_key'],
    ['quota',                     { status: 429, body: {} },                                                     'rate_limited'],
    ['panne',                     { status: 503, body: {} },                                                     'unreachable'],
    ['200 sans compte',           { status: 200, body: { ok: true } },                                           'unexpected'],
  ])('%s', async (_l, response, reason) => {
    fake.program('test', response)
    expect(await ecomDeliveryAdapter.verify(CREDS)).toMatchObject({ ok: false, reason })
  })

  it('message d’erreur de l’API : secrets retirés', async () => {
    fake.program('test', { status: 422, body: { error: { code: 'validation', message: `Clé ${FAKE_ECOM_KEY} invalide` } } })
    const err = await ecomRequest('test', AUTH).catch((e: EcomError) => e) as EcomError
    expect(err).toMatchObject({ code: 'unexpected', status: 422, apiCode: 'validation' })
    expect(err.detail).not.toContain(FAKE_ECOM_KEY)
    expect(JSON.stringify(err.diagnostic)).not.toContain(FAKE_ECOM_KEY)
  })
})

// ── Vérification du colis d'origine ──────────────────────────────────────────

const verify = (o: { orderId?: string; trackingNumber?: string | null; phone?: string | null } = {}) =>
  verifyClaimShipment({
    vendorId: VENDOR, orderId: o.orderId ?? 'CMD-1', customerPhone: o.phone === undefined ? PHONE : o.phone,
    productSku: null, productName: 'Nike Air Max 42', trackingNumber: o.trackingNumber, orderDate: null,
  })
const add = (o: Partial<FakeEcomParcel> = {}) => {
  const p = ecomParcel(o)
  fake.state.parcels.push(p)
  return p
}

describe('vérification', () => {
  it('livré, par n° de suivi (casse et espaces ignorés) : VERIFIED, date de l’étape « Livrée »', async () => {
    const p = add({ tracking: 'ECBGB031' })
    expect(await verify({ trackingNumber: ' ecbgb031 ' })).toMatchObject({
      outcome:  'recorded',
      shipment: {
        provider: 'ECOM_DELIVERY', externalParcelId: p.tracking, trackingNumber: p.tracking, verificationStatus: 'VERIFIED',
        deliveredAt: new Date('2026-12-06T14:00:00Z'), flags: [],
      },
    })
    expect(paths()).toEqual(['GET colis/ECBGB031'])
    expectOnlyEcom()
    expectCleanLogs()
  })

  it('livré, par n° de commande (`id_externe`)', async () => {
    const p = add()
    expect(await verify()).toMatchObject({ shipment: { externalParcelId: p.tracking, verificationStatus: 'VERIFIED' } })
    expect(paths()).toEqual(['POST colis/statuts', `GET colis/${p.tracking}`])
  })

  it.each(['Encaisser', 'Recouvert'])('« %s » : toujours livré', async (situation) => {
    add({ situation })
    expect(await verify()).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', deliveredAt: new Date('2026-12-06T14:00:00Z') } })
  })

  it('aucun colis pour ce n° de commande : non vérifiée, jamais refusée', async () => {
    expect(await verify()).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('référence différente : non vérifiée, avec avertissement', async () => {
    const p = add({ id_externe: 'AUTRE-9' })
    const res = await verify({ trackingNumber: p.tracking })
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('`id_externe` vide : rien à comparer, vérifiée', async () => {
    const p = add({ id_externe: null })
    expect(await verify({ trackingNumber: p.tracking })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED' } })
  })

  it.each([
    ['en livraison', { situation: 'Sortir en livraison', historique: [] }, 'PARCEL_NOT_DELIVERED'],
    ['annulé',       { situation: 'Annuler', historique: [] },             'PARCEL_RETURNED'],
  ])('%s : refusée', async (_l, o, code) => {
    const p = add(o)
    expect(await verify({ trackingNumber: p.tracking })).toMatchObject({ outcome: 'blocked', code })
  })

  it('livré puis annulé : non vérifiée, à traiter à la main', async () => {
    const p = add({ situation: 'Annuler' })
    expect(await verify({ trackingNumber: p.tracking })).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('colis annulé puis renvoyé sous le même n° de commande : le colis livré est retenu', async () => {
    add({ situation: 'Annuler', historique: [] })
    const good = add()
    expect(await verify()).toMatchObject({ shipment: { externalParcelId: good.tracking, verificationStatus: 'VERIFIED' } })
  })

  it('colis « BIZ » et supprimés : jamais un colis d’origine', async () => {
    add({ situation: 'BIZ', historique: [] })
    add({ situation: 'Supprimée', historique: [] })
    const good = add()
    expect(await verify()).toMatchObject({ shipment: { externalParcelId: good.tracking, verificationStatus: 'VERIFIED' } })
    expect(await ecomDeliveryAdapter.findShipmentByTracking!(CREDS, fake.state.parcels[0].tracking, {})).toEqual({ status: 'not_found' })
  })

  it('panne : non vérifiée ; Token refusé : intégration « à reconnecter »', async () => {
    const p = add()
    fake.program(`colis/${p.tracking}`, { status: 503, body: {} })
    expect(await verify({ trackingNumber: p.tracking })).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(h.mockMarkUnverified).not.toHaveBeenCalled()
    fake.program(`colis/${p.tracking}`, { status: 401, body: { error: { code: 'api_non_autorise', message: 'x' } } })
    await verify({ trackingNumber: p.tracking })
    expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, 'ECOM_DELIVERY')
    expectCleanLogs()
  })

  it('portail sans compte : colis lu par son n° de suivi, téléphone et n° de commande rendus', async () => {
    const p = add()
    expect(await ecomDeliveryAdapter.findShipmentByTracking!(CREDS, p.tracking, {})).toMatchObject({
      status:   'found',
      shipment: { trackingNumber: p.tracking, delivered: true, returned: false, customerPhones: [PHONE], orderReference: 'CMD-1' },
    })
    expect(await ecomDeliveryAdapter.findShipmentByTracking!(CREDS, 'ECBINCONNU', {})).toEqual({ status: 'not_found' })
  })
})

// ── Opérations ───────────────────────────────────────────────────────────────

describe('opérations', () => {
  let original: FakeEcomParcel

  function seed(aiDecision: string, o: Partial<FakeEcomParcel> = {}, creds = CREDS) {
    connect(creds)
    original = add(o)
    h.db.t.integrations.push({ id: 'intE', vendorId: VENDOR, provider: 'ECOM_DELIVERY', isActive: true, carrierKey: null })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Benali', customerPhone: PHONE,
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'ECOM_DELIVERY', externalParcelId: original.tracking, matchedProductSku: null, verificationStatus: 'VERIFIED' },
    })
  }
  const claimRow = async () => (await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }))! as never
  const last = () => fake.state.parcels.at(-1)!
  const create = (o: Partial<CreateOperationInput> = {}) => createOperation({
    vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
    recipient: RECIPIENT, deliveryMode: 'HOME', ...o,
  })

  it('échange, fenêtre : mode, tarifs et bureaux de la wilaya ; destinataire prérempli, adresse à saisir', async () => {
    seed('Exchange')
    expect(availableActions(await claimRow(), true)).toEqual(['EXCHANGE'])
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({
      ok:    true,
      draft: {
        followUpStep: 'PRODUCT_RECEIVED', amounts: { VENDOR: 0, CUSTOMER: 450 }, amountEditable: true, estimatedFees: 450,
        products: [{ productId: original.tracking, name: 'Nike Air Max 42' }], preselectedProductId: original.tracking,
        recipient: { firstName: 'Ahmed', lastName: 'Benali', phone: PHONE, address: '' },
        deliveryMode: {
          value: 'HOME', detected: true, fees: { HOME: 450, STOP_DESK: 200 }, desk: null,
          desks: [{ code: '16B' }, { code: '16E' }],
        },
      },
    })
    // Commune du client connue : rien à choisir ; aucune création.
    expect(prep.ok && prep.draft.deliveryMode).not.toHaveProperty('communes')
    expect(creates()).toBe(0)
    expectOnlyEcom()
  })

  it('colis d’origine en stop desk : bureau présélectionné, commune à choisir pour le domicile', async () => {
    seed('Exchange', { stopdesk: 1, code_stopdesk: '16E' })
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({
      ok:    true,
      draft: { estimatedFees: 200, deliveryMode: { value: 'STOP_DESK', desk: '16E', communes: [{ name: 'Alger Centre' }, { name: 'Hydra' }] } },
    })
    const choice = prep.ok ? prep.draft.deliveryMode : undefined
    expect(communeRequired(choice, 'STOP_DESK')).toBe(false)
    expect(communeRequired(choice, 'HOME')).toBe(true)
  })

  it('tarifs et bureaux indisponibles : la fenêtre s’ouvre, à domicile', async () => {
    seed('Exchange', { stopdesk: 1, code_stopdesk: '16E' })
    fake.program('tarifs', { status: 503, body: {} })
    fake.program('stopdesks', { status: 503, body: {} })
    fake.program('communes', { status: 503, body: {} })
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({ ok: true, draft: { estimatedFees: null, deliveryMode: { value: 'HOME', desks: [] } } })
    expect(prep.ok && prep.draft.deliveryMode?.note).toMatch(/bureaux.*indisponible.*communes.*indisponible/)
  })

  it('échange à domicile : un colis `echange: 1` confirmé, commune du colis d’origine', async () => {
    seed('Exchange')
    expect(await create({ amount: 450, feePayer: 'CUSTOMER', quantity: 2 })).toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.created).toEqual([{
      nom_complet: 'Ahmed Benali', mobile_1: PHONE, id_wilaya: 16, commune: 'Alger Centre', adresse: ADDRESS,
      article: 'Nike Air Max 42', quantite: 2, total: 450, stopdesk: 0, echange: 1, confirmee: 1,
      note_fournisseur: expect.stringContaining('échange'), id_externe: ecomReference(CLAIM, 'EXCHANGE'),
    }])
    expect(h.db.t.operations).toMatchObject([{
      provider: 'ECOM_DELIVERY', type: 'EXCHANGE', requestStatus: 'CREATED', manualStep: 'PRODUCT_RECEIVED', deliveryPrice: 450, errorMessage: null,
    }])
    expect(h.db.t.parcels).toMatchObject([{ role: 'NEW', externalParcelId: last().tracking, trackingNumber: last().tracking, rawStateName: 'En Traitement' }])
    expectOnlyEcom()
    expectCleanLogs()
  })

  it('échange en stop desk : code du bureau, ni commune ni adresse', async () => {
    seed('Exchange')
    expect(await create({ deliveryMode: 'STOP_DESK', stationCode: '16B', recipient: { ...RECIPIENT, address: '' } })).toMatchObject({ ok: true })
    expect(fake.state.created[0]).toMatchObject({ stopdesk: 1, code_stopdesk: '16B' })
    expect(fake.state.created[0]).not.toHaveProperty('commune')
    expect(fake.state.created[0]).not.toHaveProperty('adresse')
  })

  it.each([
    ['bureau d’une autre wilaya',  { deliveryMode: 'STOP_DESK', stationCode: '31A' }, /wilaya/],
    ['stop desk sans bureau',      { deliveryMode: 'STOP_DESK' },                     /bureau/],
    ['domicile sans adresse',      { recipient: { ...RECIPIENT, address: '' } },      /adresse/],
    ['adresse trop longue',        { recipient: { ...RECIPIENT, address: 'a'.repeat(101) } }, /100 caractères/],
    ['téléphone invalide',         { recipient: { ...RECIPIENT, phone: '12345' } },   /Téléphone/],
    ['destinataire absent',        { recipient: null },                              /destinataire/],
    ['montant au-delà du maximum', { amount: 150_001 },                               /Montant/],
  ] as [string, Partial<CreateOperationInput>, RegExp][])('%s : refusé avant toute création', async (_l, o, error) => {
    seed('Exchange')
    expect(await create(o)).toMatchObject({ ok: false, code: 'invalid', error: expect.stringMatching(error) })
    expect(creates()).toBe(0)
    expect(h.db.t.operations).toHaveLength(0)
  })

  it('stop desk renvoyé à domicile : commune choisie dans la liste, jamais celle du bureau', async () => {
    seed('Exchange', { stopdesk: 1, code_stopdesk: '16E' })
    expect(await create()).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('commune') })
    expect(await create({ commune: 'Zone fermée' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(await create({ commune: 'Oran' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(creates()).toBe(0)
    expect(await create({ commune: 'Hydra' })).toMatchObject({ ok: true })
    expect(fake.state.created[0]).toMatchObject({ stopdesk: 0, commune: 'Hydra' })
  })

  it('compte sans colis à 0 DA : minimum annoncé, contrôlé avant l’envoi, selon le mode', async () => {
    seed('Exchange')
    fake.state.account.colis_0da = false
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep.ok && prep.draft.deliveryMode?.note).toMatch(/450 DA à domicile, 200 DA en stop desk/)
    expect(await create({ amount: 449 })).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('450 DA') })
    expect(creates()).toBe(0)
    expect(await create({ amount: 200, deliveryMode: 'STOP_DESK', stationCode: '16B' })).toMatchObject({ ok: true })
  })

  it('tarif à 0 dans la wilaya : aucun minimum', async () => {
    seed('Exchange', { id_wilaya: 5, commune: 'Batna' })
    fake.state.account.colis_0da = false
    fake.state.communes.push({ id: 9, id_wilaya: 5, commune: 'Batna', livrable: true })
    expect(await create()).toMatchObject({ ok: true })
  })

  it('refus `total_insuffisant` par E-com Delivery (tarifs illisibles) : échec certain, minimum affiché, relance possible', async () => {
    seed('Exchange')
    fake.state.account.colis_0da = false
    fake.program('tarifs', { status: 503, body: {} })
    expect(await create()).toMatchObject({ ok: false, code: 'zr', error: expect.stringContaining('450 DA') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(h.db.t.parcels).toHaveLength(0)
    // Relance : recherche par référence, puis création.
    expect(await create({ amount: 450 })).toMatchObject({ ok: true })
    expect(h.db.t.parcels).toHaveLength(1)
  })

  it('compte avec stock : refusé clairement, rien n’est créé', async () => {
    seed('Exchange')
    fake.state.account.stock = true
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: false, error: expect.stringContaining('stock') })
    expect(await create()).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('stock') })
    expect(creates()).toBe(0)
  })

  it('compte bloqué (403) : échec certain, la connexion reste active', async () => {
    seed('Exchange')
    fake.program('colis', { status: 403, body: { error: { code: 'fournisseur_bloque', message: 'Compte bloqué' } } })
    expect(await create()).toMatchObject({ ok: false, error: expect.stringContaining('bloqué') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(h.mockMarkUnverified).not.toHaveBeenCalled()
  })

  it('« Je confirme moi-même » : colis « En Préparation », « À confirmer » affiché', async () => {
    seed('Exchange', {}, SELF)
    expect(await create()).toMatchObject({ ok: true })
    expect(fake.state.created[0]).toMatchObject({ confirmee: 0 })
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'En Préparation' }])
    const view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0].parcels[0]).toMatchObject({ stateLabel: ECOM_PENDING_LABEL })
  })

  it.each([
    ['délai dépassé',           'hang' as const],
    ['201 sans n° de suivi',    { status: 201, body: { total: 1, crees: 1, echecs: 0, resultats: [{ index: 0, ok: true }] } }],
    ['panne 500',               { status: 500, body: {} }],
  ])('%s à la création : issue inconnue, jamais recréée', async (_l, response) => {
    seed('Exchange')
    if (response === 'hang') {
      const realTimeout = AbortSignal.timeout.bind(AbortSignal)
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(30))
    }
    fake.program('colis', response)
    expect(await create()).toMatchObject({ ok: false, code: 'uncertain' })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN', externalReference: ecomReference(CLAIM, 'EXCHANGE') })
    expect(await create()).toMatchObject({ ok: false })
    expect(creates()).toBe(1)
  })

  it('recherche par référence : colis rattaché ; « BIZ » et supprimés ignorés ; plusieurs : refus', async () => {
    const reference = ecomReference(CLAIM, 'EXCHANGE')
    const find = () => ecomDeliveryAdapter.findExistingOperation(CREDS, 'EXCHANGE', { reference, since: new Date() })
    expect(await find()).toBeNull()
    add({ id_externe: reference, situation: 'Supprimée' })
    add({ id_externe: reference, situation: 'BIZ' })
    expect(await find()).toBeNull()
    const mine = add({ id_externe: reference, situation: 'En Traitement', etat_logistique: null })
    expect(await find()).toMatchObject({ parcels: [{ role: 'NEW', externalParcelId: mine.tracking, initialState: 'En Traitement' }] })
    add({ id_externe: reference, situation: 'En Traitement' })
    await expect(find()).rejects.toThrow(/Plusieurs colis/)
    // Réponse sans liste : jamais lue comme « aucun colis ».
    fake.program('colis/statuts', { status: 200, body: {} })
    await expect(find()).rejects.toBeInstanceOf(EcomError)
  })

  it('remboursement : étape manuelle, aucun appel à E-com Delivery', async () => {
    seed('Refund')
    expect(availableActions(await claimRow(), true)).toEqual(['REFUND'])
    expect(await prepareOperation(VENDOR, CLAIM, 'REFUND')).toMatchObject({ ok: true, draft: { manualStep: 'REFUND_PAID', amounts: { VENDOR: 8900 } } })
    expect(await create({ type: 'REFUND', amount: 8900, recipient: null, deliveryMode: null })).toMatchObject({ ok: true })
    expect(fake.state.requests).toHaveLength(0)
    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
  })

  it('réparation : produit reçu (étape manuelle), puis renvoi `echange: 0`', async () => {
    seed('Repair')
    expect(await create({ type: 'REPAIR_PICKUP', recipient: null, deliveryMode: null })).toMatchObject({ ok: true })
    expect(fake.state.requests).toHaveLength(0)
    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
    expect(availableActions(await claimRow(), true)).toEqual(['REPAIR_RESEND'])
    expect(await create({ type: 'REPAIR_RESEND' })).toMatchObject({ ok: true })
    expect(fake.state.created).toMatchObject([{ echange: 0, quantite: 1, id_externe: ecomReference(CLAIM, 'REPAIR_RESEND') }])
  })

  it('suivi : « En Préparation » ne fait pas reculer, inconnu conservé, échange terminé à « Produit reçu »', async () => {
    seed('Exchange')
    await create()
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'En Traitement' }])

    last().historique.push(
      step('Sortir en livraison', '2026-12-21 09:00:00+00:00'),
      step('Libellé jamais vu', '2026-12-21 10:00:00+00:00'),
    )
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'Sortir en livraison' }])
    expect(h.db.t.parcelEvents.map((e) => e.stateName)).toContain('Libellé jamais vu')
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'IN_PROGRESS' })

    last().historique.push(step('Livrée', '2026-12-22 15:00:00+00:00'))
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'IN_PROGRESS', manualConfirmedAt: null })
    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
    expect((await getClaimLogisticsView(CLAIM, VENDOR)).operations[0]).toMatchObject({ logisticStatus: 'COMPLETED' })
  })

  it('suivi : colis annulé, opération en échec', async () => {
    seed('Exchange')
    await create()
    last().historique.push(step('Annuler x3', '2026-12-23 09:00:00+00:00'))
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'FAILED' })
  })

  it('suivi par lots de 40 au plus', async () => {
    const trackings = Array.from({ length: 41 }, (_, i) => `ECBL${i}`)
    await expect(ecomDeliveryAdapter.fetchParcelHistories!(CREDS, trackings)).rejects.toBeInstanceOf(EcomError)
    expect(fake.state.requests).toHaveLength(0)
  })
})

// ── Détails ──────────────────────────────────────────────────────────────────

describe('référence, téléphone, dates, états', () => {
  it('référence : 20 caractères, stable, différente par réclamation et par opération', () => {
    const a = ecomReference(CLAIM, 'EXCHANGE')
    expect(a).toMatch(/^FLW-[A-Z2-7]{12}-ECH$/)
    expect(a).toHaveLength(20)
    expect(ecomReference(CLAIM, 'EXCHANGE')).toBe(a)
    expect(new Set([a, ecomReference(CLAIM, 'REPAIR_RESEND'), ecomReference(`${CLAIM}2`, 'EXCHANGE')]).size).toBe(3)
  })

  it.each([
    ['0770 12 34 56', '0770123456'], ['+213 770 12 34 56', '0770123456'], ['00213770123456', '0770123456'],
    ['021 23 45 67', '021234567'], ['12345', null], ['', null], [null, null],
  ])('téléphone %s', (raw, expected) => expect(ecomPhone(raw)).toBe(expected))

  it('dates : décalage horaire respecté', () => {
    expect(parseEcomDate('2026-06-12 20:49:16+00:00')).toEqual(new Date('2026-06-12T20:49:16Z'))
    expect(parseEcomDate('pas une date')).toBeNull()
    expect(parseEcomDate(null)).toBeNull()
  })

  it.each([
    ['En Préparation', 'CREATED'], ['En Traitement', 'CREATED'], ['EnCours', 'CREATED'], [null, 'CREATED'],
    ['Au Bureau', 'IN_TRANSIT'], ['Ne Réponde pas #2', 'IN_TRANSIT'], ['Retour de Dispatche', 'IN_TRANSIT'],
    ['LIVRÉE', 'DELIVERED'], ['Recouvert', 'DELIVERED'], ['Annuler x3', 'FAILED'], ['Supprimée', 'FAILED'],
    ['BIZ', 'UNKNOWN'], ['constructor', 'UNKNOWN'], ['Autre chose', 'UNKNOWN'],
  ])('état %s : %s', (raw, phase) => expect(ecomStatePhase(raw)).toBe(phase))

  it('commune demandée : Ecotrack dans les deux modes, jamais sans liste', () => {
    const base: DeliveryModeChoice = { value: 'HOME', detected: true, fees: { HOME: null, STOP_DESK: null } }
    const communes = [{ name: 'Arzew', hasStopDesk: true }]
    expect(communeRequired({ ...base, communes }, 'HOME')).toBe(true)
    expect(communeRequired({ ...base, communes }, 'STOP_DESK')).toBe(true)
    expect(communeRequired({ ...base, desks: [] }, 'HOME')).toBe(false)
    expect(communeRequired(undefined, 'HOME')).toBe(false)
  })
})
