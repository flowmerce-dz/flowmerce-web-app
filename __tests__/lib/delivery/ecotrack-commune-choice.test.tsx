// Ecotrack sans commune du colis d'origine (Anderson, réponses réelles du
// 31/12/2026) : le marchand choisit la commune, le serveur la revérifie.
// Jamais d'appel réseau : `fetch` est remplacé par le faux serveur Ecotrack.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createFakeEcotrack, ecotrackOrder, FAKE_ECOTRACK_TOKEN } from './fake-ecotrack'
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

import { CommuneField } from '@/components/claims/CommuneField'
import { ecotrackAdapter } from '@/lib/delivery/ecotrack/adapter'
import { resetEcotrackLimiter } from '@/lib/delivery/ecotrack/rate-limit'
import { createOperation, prepareOperation, type CreateOperationInput } from '@/lib/delivery/operations'
import { communesForMode, type DeliveryMode, type OperationInput } from '@/lib/delivery/types'

const HOST   = 'anderson-ecommerce.ecotrack.dz'
const CREDS  = { company: 'anderson', apiToken: FAKE_ECOTRACK_TOKEN, selfValidate: false }
const VENDOR = 'vendorC'
const CLAIM  = 'clm_000000000000000commune'
const TYPES  = ['EXCHANGE', 'REFUND', 'REPAIR_PICKUP', 'REPAIR_RESEND'] as const
type OpType = (typeof TYPES)[number]
let fake: ReturnType<typeof createFakeEcotrack>

const paths = () => fake.state.requests.map((r) => `${r.method} ${r.url.pathname.replace('/api/v1/', '')}`)
const posts = () => fake.state.requests.filter((r) => r.method === 'POST')

const commune = (nom: string, has_stop_desk = 0, is_active = 1, wilaya_id = 31) =>
  ({ nom, wilaya_id, code_postal: '3100', has_stop_desk, is_active })

/** Commande réelle : pas de `commune`, mais `commune_id`, `wilaya_id` et `stop_desk`. */
function andersonOrder(o: Record<string, unknown> = {}) {
  const order = ecotrackOrder({ wilaya_id: 31, commune_id: 1030, stop_desk: 1, adresse: 'Rue de Arzew, Oran', ...o })
  if (!('commune' in o)) delete order.commune
  fake.state.orders.push(order)
  return order
}

const opInput = (tracking: string, o: Partial<OperationInput> = {}): OperationInput => ({
  externalParcelId: tracking, matchedProductSku: null, claimId: CLAIM, amount: 0, quantity: 1,
  productId: null, catalogProduct: null, flowmercePrice: null, feePayer: 'VENDOR', recipient: null, ...o,
})
const preview = (type: OpType, tracking: string) =>
  ecotrackAdapter.previewOperation(CREDS, type, { externalParcelId: tracking, matchedProductSku: null })
const build = (type: OpType, tracking: string, name: string | null, deliveryMode: DeliveryMode = 'STOP_DESK') =>
  ecotrackAdapter.buildOperation(CREDS, type, opInput(tracking, { deliveryMode, commune: name }))

beforeEach(() => {
  vi.clearAllMocks()
  resetEcotrackLimiter()
  h.db = createFakeDb()
  fake = createFakeEcotrack({ [HOST]: FAKE_ECOTRACK_TOKEN })
  vi.stubGlobal('fetch', vi.fn(fake.fetch))
  h.mockCreds.mockImplementation(async (_v: string, p: string) =>
    p === 'ECOTRACK' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
  fake.state.communes = [
    commune('Oran', 1), commune('Es Sénia', 1), commune('Arzew'), commune('Aïn El Turk', 1),
    commune('Boutlelis', 1, 0), commune('Hydra', 1, 1, 16),
  ]
})
afterEach(() => { vi.unstubAllGlobals() })

describe('aperçu : commune absente de get/orders', () => {
  it.each(TYPES)('%s : mode lu dans get/orders, communes actives de la wilaya triées, rien de présélectionné', async (type) => {
    const o = andersonOrder()
    const { deliveryMode } = await preview(type, o.tracking)
    expect(deliveryMode).toMatchObject({
      value: 'STOP_DESK', detected: true,
      communes: [
        { name: 'Aïn El Turk', hasStopDesk: true }, { name: 'Arzew', hasStopDesk: false },
        { name: 'Es Sénia', hasStopDesk: true },    { name: 'Oran', hasStopDesk: true },
      ],
    })
    expect(deliveryMode).not.toHaveProperty('commune')
    expect(paths()).toEqual(['GET get/orders', 'GET get/communes', 'GET get/fees'])
    expect(fake.state.requests[1].url.searchParams.get('wilaya_id')).toBe('31')
  })

  it('stop_desk = 0 : domicile, sans get/orders/status ; stop_desk absent : get/orders/status', async () => {
    const home = andersonOrder({ stop_desk: '0' })
    expect((await preview('EXCHANGE', home.tracking)).deliveryMode).toMatchObject({ value: 'HOME', detected: true })
    expect(paths()).not.toContain('GET get/orders/status')
    const none = andersonOrder({ stop_desk: undefined })
    fake.state.desks[none.tracking] = { desk_commune: 'Oran' }
    expect((await preview('EXCHANGE', none.tracking)).deliveryMode).toMatchObject({ value: 'STOP_DESK', detected: true })
    expect(paths()).toContain('GET get/orders/status')
  })

  it('réponse en objet indexé (forme de la doc) : lue comme une liste ; doublons et lignes illisibles écartés', async () => {
    const o = andersonOrder()
    fake.respond({ status: 200, body: { current_page: 1, last_page: 1, data: [o] } })
    fake.respond({ status: 200, body: { 0: commune('Oran'), 1: commune('Oran', 1), 2: { nom: null }, 3: null, 4: commune('Arzew') } })
    expect((await preview('EXCHANGE', o.tracking)).deliveryMode?.communes)
      .toEqual([{ name: 'Arzew', hasStopDesk: false }, { name: 'Oran', hasStopDesk: true }])
  })
})

describe('commune renvoyée par get/orders : aucun changement', () => {
  it.each(TYPES)('%s : reprise telle quelle, aucun choix ni appel à get/communes', async (type) => {
    const o = andersonOrder({ commune: 'Bir El Djir' })
    expect((await preview(type, o.tracking)).deliveryMode).not.toHaveProperty('communes')
    // Un choix reçu malgré tout est ignoré.
    expect(await build(type, o.tracking, 'Oran')).toMatchObject({ order: { commune: 'Bir El Djir', stop_desk: 1 } })
    expect(paths()).not.toContain('GET get/communes')
  })
})

describe('construction : commune revérifiée chez la société', () => {
  it.each(TYPES)('%s : construit avec la commune choisie (espace et accent), nom exact de la liste', async (type) => {
    const o = andersonOrder()
    // Même nom, accent décomposé et espaces autour : c'est celui de la liste qui part.
    const req = await build(type, o.tracking, ` ${'Es Sénia'.normalize('NFD')} `)
    expect(req.order).toMatchObject({ commune: 'Es Sénia', code_wilaya: 31, stop_desk: 1 })
    expect(posts()).toHaveLength(0)
  })

  it.each(TYPES)('%s : absente, inconnue, d’une autre wilaya, inactive ou sans bureau : refus', async (type) => {
    const o = andersonOrder()
    await expect(build(type, o.tracking, null)).rejects.toThrow('Choisissez la commune du client.')
    await expect(build(type, o.tracking, '  ')).rejects.toThrow('Choisissez la commune du client.')
    for (const name of ['Nulle Part', 'Hydra', 'Boutlelis', '1030']) {
      await expect(build(type, o.tracking, name)).rejects.toThrow('ne livre pas la commune choisie dans la wilaya 31')
    }
    await expect(build(type, o.tracking, 'Arzew')).rejects.toThrow('n’a pas de bureau à Arzew')
    expect(posts()).toHaveLength(0)
  })

  it('autre wilaya : refusée même si get/communes ignore le filtre', async () => {
    const o = andersonOrder()
    fake.respond({ status: 200, body: { current_page: 1, last_page: 1, data: [o] } })
    fake.respond({ status: 200, body: fake.state.communes })
    await expect(build('EXCHANGE', o.tracking, 'Hydra')).rejects.toThrow('ne livre pas')
  })

  it('à domicile : une commune sans bureau est acceptée', async () => {
    const o = andersonOrder()
    expect(await build('EXCHANGE', o.tracking, 'Arzew', 'HOME')).toMatchObject({ order: { commune: 'Arzew', stop_desk: 0 } })
  })

  it('sans mode transmis : celui du colis (stop desk) décide aussi des communes permises', async () => {
    const o = andersonOrder()
    await expect(ecotrackAdapter.buildOperation(CREDS, 'EXCHANGE', opInput(o.tracking, { commune: 'Arzew' }))).rejects.toThrow('pas de bureau')
  })
})

describe('de bout en bout avec le code métier commun', () => {
  function seed(aiDecision = 'Exchange') {
    const o = andersonOrder()
    h.db.t.integrations.push({ id: 'intC', vendorId: VENDOR, provider: 'ECOTRACK', isActive: true, carrierKey: 'anderson' })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Benali', customerPhone: '0555123456',
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'ECOTRACK', externalParcelId: o.tracking, matchedProductSku: null, verificationStatus: 'VERIFIED' },
    })
    return o
  }
  const create = (o: Partial<CreateOperationInput> = {}) => createOperation({
    vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'STOP_DESK', ...o,
  })

  it('échange : communes proposées, puis créé avec « Aïn El Turk »', async () => {
    seed()
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep.ok && prep.draft.deliveryMode?.communes).toHaveLength(4)
    expect(await create({ commune: 'Aïn El Turk' })).toMatchObject({ ok: true })
    expect(fake.state.created).toMatchObject([{ type: 2, commune: 'Aïn El Turk', code_wilaya: 31, stop_desk: 1 }])
  })

  it('refus : aucune opération enregistrée, rien n’est créé', async () => {
    seed()
    expect(await create()).toEqual({ ok: false, code: 'invalid', error: 'Choisissez la commune du client.' })
    expect(await create({ commune: 'Arzew' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(await create({ commune: 'x'.repeat(256) })).toEqual({ ok: false, code: 'invalid', error: 'Commune invalide.' })
    expect(await create({ commune: 'Or\u0000an' })).toEqual({ ok: false, code: 'invalid', error: 'Commune invalide.' })
    // Un nom de commune n'est toujours pas un code de bureau.
    expect(await create({ stationCode: 'Es Sénia' })).toEqual({ ok: false, code: 'invalid', error: 'Bureau invalide.' })
    expect(h.db.t.operations).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })

  it.each([
    ['5xx', { status: 503 }, 'est indisponible. Rien n’a été créé'],
    ['404', { status: 404, body: { message: '' } }, 'est indisponible. Rien n’a été créé'],
    ['vide', { status: 200, body: [] }, 'aucune commune livrable dans la wilaya 31. Rien n’a été créé'],
  ])('liste %s : message clair à l’ouverture et à la confirmation', async (_l, response, message) => {
    const o = seed()
    const order = { status: 200, body: { current_page: 1, last_page: 1, data: [o] } }
    fake.respond(order); fake.respond(response)
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toEqual({ ok: false, error: expect.stringContaining(message) })
    fake.respond(order); fake.respond(response)
    expect(await create({ commune: 'Oran' })).toEqual({ ok: false, code: 'invalid', error: expect.stringContaining(message) })
    expect(h.db.t.operations).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })
})

describe('CommuneField', () => {
  const communes = [{ name: 'Arzew', hasStopDesk: false }, { name: 'Es Sénia', hasStopDesk: true }]
  const render = (mode: DeliveryMode, value = '', list = communes) =>
    renderToStaticMarkup(<CommuneField communes={list} provider="Anderson Delivery" mode={mode} commune={value} onCommune={() => {}} />)

  it('choix obligatoire, sans présélection ; toutes à domicile, avec bureau seulement en stop desk', () => {
    const home = render('HOME')
    expect(home).toContain('Commune du client (obligatoire)')
    expect(home).toMatch(/<select[^>]*required/)
    expect(home).toMatch(/<option value="" disabled="" selected="">Choisissez une commune…/)
    expect(home).toContain('>Arzew</option>')
    const desk = render('STOP_DESK', 'Es Sénia')
    expect(desk).not.toContain('Arzew')
    expect(desk).toContain('<option value="Es Sénia" selected="">')
    expect(desk).toContain('Seules les communes avec un bureau')
  })

  it('stop desk sans aucun bureau dans la wilaya : message, pas de liste vide', () => {
    const html = render('STOP_DESK', '', [communes[0]])
    expect(html).not.toContain('<select')
    expect(html).toContain('n’a aucun bureau dans cette wilaya')
  })

  it('communesForMode : décide aussi si un choix reste valable au changement de mode', () => {
    expect(communesForMode(communes, 'HOME')).toEqual(communes)
    expect(communesForMode(communes, 'STOP_DESK').some((c) => c.name === 'Arzew')).toBe(false)
  })
})
