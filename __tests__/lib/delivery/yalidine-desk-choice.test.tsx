// Choix du bureau (stop desk) chez Yalidine et Guepex, pour l'échange et le
// renvoi après réparation : liste de la wilaya du colis d'origine,
// présélection, contrôle du serveur, dimensions par défaut, affichage. Mêmes
// règles pour les deux transporteurs (code commun). Jamais d'appel réseau :
// `fetch` est remplacé par le faux serveur Yalidine.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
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

import { DeliveryModeField } from '@/components/claims/DeliveryModeField'
import { createOperation, prepareOperation, type CreateOperationInput } from '@/lib/delivery/operations'
import type { DeliveryModeChoice } from '@/lib/delivery/types'

const VENDOR = 'vendorD'
const CLAIM  = 'clm_00000000000000000desk'
let api: ReturnType<typeof createFakeYalidine>

const posts   = () => api.state.requests.filter((r) => r.method === 'POST')
const centers = () => api.state.requests.filter((r) => r.url.pathname === '/v1/centers')

beforeEach(() => {
  vi.clearAllMocks()
  h.db = createFakeDb()
  api  = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(api.fetch))
  h.mockCreds.mockResolvedValue({ ok: true, credentials: { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN } })
  h.mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** Réponse réelle de Guepex (31/12/2026) : `is_stopdesk` et `is_exchange` ABSENTS. */
function realGuepexParcel(): FakeYalParcel {
  const parcel = yalParcel({
    tracking: 'p-1', stopdesk_id: 310105, stopdesk_name: 'Agence Maraval [Guepex]',
    to_commune_id: 3101, to_commune_name: 'Oran',
  })
  delete parcel.is_stopdesk
  delete parcel.is_exchange
  return parcel
}

const maraval = {
  center_id: 310105, name: 'Agence Maraval [Guepex]', address: 'Rue de Maraval, Oran',
  commune_id: 3101, commune_name: 'Oran', wilaya_id: 31, wilaya_name: 'Oran',
}

const homeParcel = (o: Partial<FakeYalParcel> = {}) => yalParcel({ tracking: 'p-1', is_stopdesk: 0, stopdesk_id: null, ...o })

describe.each([
  { provider: 'YALIDINE', name: 'Yalidine', host: 'api.yalidine.app' },
  { provider: 'GUEPEX',   name: 'Guepex',   host: 'api.guepex.app' },
] as const)('$name', ({ provider, name, host }) => {
  describe.each(['EXCHANGE', 'REPAIR_RESEND'] as const)('%s', (type) => {
    function seed(parcel: FakeYalParcel) {
      api.state.parcels.push(parcel)
      h.db.t.integrations.push({ id: 'int', vendorId: VENDOR, provider, isActive: true })
      h.db.t.claims.push({
        id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision: type === 'EXCHANGE' ? 'Exchange' : 'Repair',
        customerName: 'Ahmed Ben Ali', customerPhone: '0555123456', mlInput: {}, description: '', prediction: { productPrice: 8900 },
        shipment: { provider, externalParcelId: 'p-1', matchedProductSku: null, verificationStatus: 'VERIFIED' },
      })
      // Renvoi : le produit est déjà revenu chez le marchand.
      if (type === 'REPAIR_RESEND') {
        h.db.t.operations.push({
          id: 'pickup', claimId: CLAIM, provider, type: 'REPAIR_PICKUP', requestStatus: 'CREATED', logisticStatus: 'COMPLETED',
          manualStep: 'PRODUCT_RECEIVED', manualConfirmedAt: new Date(), updatedAt: new Date(),
        })
      }
    }

    const prepare = () => prepareOperation(VENDOR, CLAIM, type)
    const create  = (stationCode: string | null, o: Partial<CreateOperationInput> = {}) => createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type, amount: 0, feePayer: 'VENDOR', deliveryMode: 'STOP_DESK',
      recipient: { firstName: 'Ahmed', lastName: 'Ben Ali', phone: '0555123456' }, stationCode, ...o,
    })
    const mode = async (): Promise<DeliveryModeChoice> => {
      const res = await prepare()
      if (!res.ok) throw new Error(res.error)
      return res.draft.deliveryMode!
    }
    const created = () => (posts()[0].body as Record<string, unknown>[])[0]

    /** Refus : rien d'enregistré pour cette opération, rien envoyé. */
    async function expectRefused(stationCode: string | null, error: string) {
      const res = await create(stationCode)
      expect(res).toMatchObject({ ok: false, error: expect.stringContaining(error) })
      expect(posts()).toHaveLength(0)
      expect(h.db.t.operations.filter((o) => o.type === type)).toHaveLength(0)
    }

    it('réponse réelle (is_stopdesk absent) : bureau 310105 présélectionné, colis construit correctement', async () => {
      seed(realGuepexParcel())
      api.state.centers.push(maraval)
      const choice = await mode()
      expect(choice).toMatchObject({ value: 'STOP_DESK', stopDeskOnly: true, desk: '310105' })
      expect(choice.desks).toContainEqual({ code: '310105', name: 'Agence Maraval [Guepex]', commune: 'Oran', fee: 450 })

      expect(await create(choice.desk!)).toMatchObject({ ok: true })
      expect(posts()).toHaveLength(1)
      expect(created()).toMatchObject({
        is_stopdesk: true, stopdesk_id: 310105, address: 'Rue de Maraval, Oran',
        to_wilaya_name: 'Oran', to_commune_name: 'Oran', from_wilaya_name: 'Alger',
        has_exchange: type === 'EXCHANGE',
        ...(type === 'EXCHANGE' ? { product_to_collect: 'Nike Air Max 42' } : {}),
      })
      expect(new Set(api.state.requests.map((r) => r.url.host))).toEqual(new Set([host]))
    })

    it('liste : bureaux de la wilaya seulement, triés par commune puis par nom', async () => {
      seed(homeParcel())
      api.state.centers.push(maraval)
      expect((await mode()).desks!.map((d) => [d.commune, d.name])).toEqual([
        ['Bir El Djir', 'Agence Bir El Djir'],
        ['Oran', 'Agence Maraval [Guepex]'],
        ['Oran', 'Agence Oran Centre'],
      ])
      expect(centers()[0].url.searchParams.get('wilaya_id')).toBe('31')
    })

    it('livré à domicile : aucune présélection, refus sans choix, création avec un bureau d’une autre commune', async () => {
      seed(homeParcel())
      expect((await mode()).desk).toBeNull()

      await expectRefused(null, `Choisissez le bureau ${name}`)
      await expectRefused('  ', `Choisissez le bureau ${name}`)

      // Colis d'origine à Oran ; tout vient du bureau choisi, à Bir El Djir.
      expect(await create('310201')).toMatchObject({ ok: true })
      expect(created()).toMatchObject({
        is_stopdesk: true, stopdesk_id: 310201,
        to_wilaya_name: 'Oran', to_commune_name: 'Bir El Djir', address: 'Cité Akid Lotfi, Bir El Djir',
      })
    })

    it('is_stopdesk false avec un stopdesk_id, bureau disparu de la liste : aucune présélection', async () => {
      seed(homeParcel({ stopdesk_id: 31001 }))
      expect((await mode()).desk).toBeNull()
      Object.assign(api.state.parcels[0], { is_stopdesk: 1, stopdesk_id: 319999 })
      expect((await mode()).desk).toBeNull()
      Object.assign(api.state.parcels[0], { is_stopdesk: 1, stopdesk_id: 31001 })
      expect((await mode()).desk).toBe('31001')
    })

    it('bureau inconnu ou d’une autre wilaya : refusé, même si l’API ignore le filtre wilaya_id', async () => {
      seed(homeParcel())
      await expectRefused('999999', `Bureau ${name} inconnu ou hors de la wilaya`)
      await expectRefused('163001', `Bureau ${name} inconnu ou hors de la wilaya`)

      const all = [...api.state.centers]
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input)).pathname === '/v1/centers'
          ? new Response(JSON.stringify({ has_more: false, data: all, links: {} }), { status: 200 })
          : api.fetch(input, init)))
      expect((await mode()).desks!.map((d) => d.code)).not.toContain('163001')
      await expectRefused('163001', `Bureau ${name} inconnu ou hors de la wilaya`)
    })

    it('liste sur plusieurs pages : tout est lu, un bureau de la dernière page est accepté', async () => {
      seed(realGuepexParcel())
      api.state.centers.push(maraval)
      api.state.centersPageSize = 1
      const choice = await mode()
      expect(choice.desks).toHaveLength(3)
      expect(choice.desk).toBe('310105')
      expect(centers()).toHaveLength(3)
      expect(await create('310105')).toMatchObject({ ok: true })
    })

    it('aucun bureau dans la wilaya : message clair, rien n’est créé', async () => {
      seed(homeParcel())
      api.state.centers.splice(0, 2)
      expect(await prepare()).toEqual({ ok: false, error: expect.stringContaining(`Aucun bureau ${name} dans la wilaya Oran`) })
      await expectRefused('31001', `Aucun bureau ${name} dans la wilaya Oran`)
    })

    it.each([
      ['panne réseau',  () => { throw new TypeError('fetch failed') }],
      ['erreur 500',    () => new Response('{}', { status: 500 })],
      ['réponse illisible', () => new Response('<html>', { status: 200 })],
    ])('liste indisponible (%s) : message clair, rien n’est créé', async (_label, respond) => {
      seed(homeParcel())
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input)).pathname === '/v1/centers' ? respond() : api.fetch(input, init)))
      const error = `Liste des bureaux ${name} indisponible : rien n’a été créé.`
      expect(await prepare()).toEqual({ ok: false, error: expect.stringContaining(error) })
      await expectRefused('31001', error)
    })

    it('identifiants refusés sur la liste : message et déconnexion habituels', async () => {
      seed(homeParcel())
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input)).pathname === '/v1/centers' ? new Response('{}', { status: 401 }) : api.fetch(input, init)))
      expect(await prepare()).toEqual({ ok: false, error: `Identifiants ${name} refusés. Reconnectez ${name} dans Intégration livraison.` })
      expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, provider)
    })

    it('bureau sans adresse : son nom ; sans commune : refusé', async () => {
      seed(homeParcel())
      api.state.centers[0].commune_name = null
      await expectRefused('31001', 'Adresse, commune ou wilaya de ce bureau inconnue')
      api.state.centers[1].address = null
      expect(await create('310201')).toMatchObject({ ok: true })
      expect(created()).toMatchObject({ address: 'Agence Bir El Djir' })
    })

    it.each([
      ['absents',              { length: null, width: null, height: null, weight: null }, { length: 30, width: 20, height: 10, weight: 1 }],
      ['à 0',                  { length: 0, width: 0, height: 0, weight: 0 },             { length: 30, width: 20, height: 10, weight: 1 }],
      ['une dimension à 0',    { length: 50, width: 0, height: 12, weight: 3 },           { length: 30, width: 20, height: 10, weight: 3 }],
      ['poids seul absent',    { length: 50, width: 40, height: 12, weight: null },       { length: 50, width: 40, height: 12, weight: 1 }],
      ['poids de 0,4 kg',      { length: 50, width: 40, height: 12, weight: 0.4 },        { length: 50, width: 40, height: 12, weight: 1 }],
    ])('dimensions et poids %s', async (_label, origin, expected) => {
      seed(homeParcel(origin))
      expect(await create('31001')).toMatchObject({ ok: true })
      expect(created()).toMatchObject(expected)
    })

    const feesOf = async () => Object.fromEntries((await mode()).desks!.map((d) => [d.code, d.fee]))

    it('frais estimés : tarif stop desk de la commune de chaque bureau, sans toucher au montant', async () => {
      seed(homeParcel())
      const res = await prepare()
      expect(res).toMatchObject({ ok: true, draft: { estimatedFees: null, amounts: { VENDOR: 0, CUSTOMER: 0 } } })
      expect(await feesOf()).toEqual({ 31001: 450, 310201: 500 })
      const req = api.state.requests.find((r) => r.url.pathname === '/v1/fees/')!
      expect(req.url.host).toBe(host)
      expect(Object.fromEntries(req.url.searchParams)).toEqual({ from_wilaya_id: '16', to_wilaya_id: '31' })
    })

    it('surpoids : poids réel ou volumétrique, le plus élevé, au-delà de 5 kg', async () => {
      seed(homeParcel({ weight: 8 }))
      expect((await feesOf())['31001']).toBe(450 + 3 * 50)
      // 50 x 40 x 30 x 0,0002 = 12 kg.
      Object.assign(api.state.parcels[0], { weight: 1, length: 50, width: 40, height: 30 })
      expect((await feesOf())['31001']).toBe(450 + 7 * 50)
      api.state.fees!.oversize_fee = null
      expect((await feesOf())['31001']).toBeNull()
    })

    it('tarifs illisibles ou commune sans tarif : frais inconnus, la création reste possible', async () => {
      seed(homeParcel())
      api.state.fees!.per_commune = { 3101: { express_desk: '450' }, 3102: { commune_id: 3102, express_desk: null } }
      expect(await feesOf()).toEqual({ 31001: 450, 310201: null })
      api.state.fees = null
      expect(await feesOf()).toEqual({ 31001: null, 310201: null })
      expect(await create('31001')).toMatchObject({ ok: true })
    })

    it('valeurs par défaut réglables ; valeur invalide ignorée', async () => {
      vi.stubEnv('YALIDINE_DEFAULT_PARCEL_DIMENSIONS_CM', '40x30x15')
      vi.stubEnv('YALIDINE_DEFAULT_PARCEL_WEIGHT_KG', '0')
      seed(homeParcel({ length: null, width: null, height: null, weight: null }))
      expect(await create('31001')).toMatchObject({ ok: true })
      expect(created()).toMatchObject({ length: 40, width: 30, height: 15, weight: 1 })
    })
  })
})

// ── Affichage ────────────────────────────────────────────────────────────────

describe('DeliveryModeField', () => {
  const desks  = [{ code: 'A1', name: 'Agence Un', commune: 'Oran' }, { code: 'B2', name: 'Bir El Djir', commune: 'Bir El Djir' }]
  const render = (choice: Partial<DeliveryModeChoice>, provider: string, station = '', mode: 'HOME' | 'STOP_DESK' = 'STOP_DESK') =>
    renderToStaticMarkup(
      <DeliveryModeField
        choice={{ value: 'STOP_DESK', detected: true, fees: { HOME: null, STOP_DESK: null }, desks, note: 'Une note.', ...choice }}
        provider={provider} mode={mode} station={station} onMode={() => {}} onStation={() => {}}
      />,
    )

  it('Yalidine, Guepex : bureau obligatoire, jamais « À domicile »', () => {
    const html = render({ stopDeskOnly: true }, 'Guepex')
    expect(html).not.toContain('À domicile')
    expect(html).not.toContain('type="radio"')
    expect(html).toContain('Bureau Guepex (obligatoire)')
    expect(html).toMatch(/<select[^>]*required/)
    expect(html).toContain('aria-describedby="logistics-station-note"')
    expect(html).toMatch(/<option value="" disabled="" selected="">Choisissez un bureau…/)
    expect(html).toContain('Agence Un (Oran)')
    expect(html).toContain('>Bir El Djir</option>')
  })

  it('bureau présélectionné', () => {
    expect(render({ stopDeskOnly: true }, 'Guepex', 'A1')).toMatch(/<option value="A1" selected="">/)
  })

  it('NOEST, MDM : les deux modes restent proposés, bureau en stop desk seulement', () => {
    const html = render({}, 'NOEST')
    expect(html.match(/type="radio"/g)).toHaveLength(2)
    expect(html).toContain('À domicile')
    expect(html).toContain('>Bureau NOEST</label>')
    expect(html).not.toContain('required')
    expect(html).not.toContain('aria-describedby')
    expect(render({}, 'NOEST', '', 'HOME')).not.toContain('<select')
    expect(render({ desks: [] }, 'NOEST', '', 'HOME')).toMatch(/<input[^>]*disabled/)
  })
})
