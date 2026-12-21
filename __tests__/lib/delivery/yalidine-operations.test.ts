// Opérations Yalidine : échange et renvoi en point relais (POST /parcels),
// étapes manuelles (remboursement, réparation étape 1). Jamais d'appel réseau :
// `fetch` est remplacé par le faux serveur Yalidine.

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

import { yalidineAdapter } from '@/lib/delivery/yalidine/adapter'
import { normalizeAlgerianPhone, yalidineErrorMessage } from '@/lib/delivery/yalidine/operations'
import { YalidineError } from '@/lib/delivery/yalidine/client'
import { OperationInputError } from '@/lib/delivery/errors'
import {
  availableActions,
  confirmManualStep,
  createOperation,
  prepareOperation,
} from '@/lib/delivery/operations'
import { claimLogistics, computeLogisticStatus } from '@/lib/delivery/logistic-status'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'
import type { OperationInput } from '@/lib/delivery/types'

const CREDS     = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
const RECIPIENT = { firstName: 'Ahmed', lastName: 'Benali', phone: '+213 555 12 34 56' }
const CENTER_ADDRESS = '5 boulevard de la Soummam, Oran'
let yal: ReturnType<typeof createFakeYalidine>

/** Colis d'origine livré en point relais (cas nominal). */
const stopdeskParcel = (o: Partial<FakeYalParcel> = {}) =>
  yalParcel({ tracking: 'yal-AAA111', is_stopdesk: 1, stopdesk_id: 31001, ...o })

const posts    = () => yal.state.requests.filter((r) => r.method === 'POST')
const lookups  = () => yal.state.requests.filter((r) => r.url.searchParams.get('is_exchange') === '1')
const allLogged = () =>
  JSON.stringify([...h.mockLog.info.mock.calls, ...h.mockLog.warn.mock.calls, ...h.mockLog.error.mock.calls])

beforeEach(() => {
  vi.clearAllMocks()
  h.db = createFakeDb()
  yal  = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(yal.fetch))
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'YALIDINE' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllGlobals())

// ── Adaptateur ───────────────────────────────────────────────────────────────

describe('contrat', () => {
  it('étapes manuelles : remboursement et réparation étape 1 ; colis en point relais ; retour d’échange facultatif', () => {
    expect(yalidineAdapter.manualSteps).toEqual({ REFUND: 'REFUND_PAID', REPAIR_PICKUP: 'PRODUCT_RECEIVED' })
    expect(yalidineAdapter.stopdeskOnly).toBe(true)
    expect(yalidineAdapter.exchangeReturnOptional).toBe(true)
    // L'API Yalidine ne fait toujours ni remboursement, ni récupération seule.
    expect(yalidineAdapter.capabilities).toMatchObject({ exchange: true, resend: true, refund: false, repairPickup: false })
  })
})

describe('fenêtre de confirmation (adaptateur)', () => {
  beforeEach(() => { yal.state.parcels.push(stopdeskParcel()) })

  it('nom et téléphone à vérifier, adresse non demandée (celle du point relais)', async () => {
    expect(await yalidineAdapter.previewOperation(CREDS, 'EXCHANGE', { externalParcelId: 'yal-AAA111', matchedProductSku: null })).toEqual({
      products: [{ productId: 'yal-AAA111', name: 'Nike Air Max 42', sku: null }],
      preselectedProductId: 'yal-AAA111',
      estimatedFees: null,
      recipientRequired: true,
      recipientAddress: false,
    })
  })

  it('colis d’origine livré à domicile : refus clair dès la fenêtre', async () => {
    Object.assign(yal.state.parcels[0], { is_stopdesk: 0, stopdesk_id: null })
    await expect(yalidineAdapter.previewOperation(CREDS, 'EXCHANGE', { externalParcelId: 'yal-AAA111', matchedProductSku: null }))
      .rejects.toThrow('qu’en point relais (stop desk)')
  })
})

describe('construction de la demande (sans rien créer)', () => {
  const opInput = (o: Partial<OperationInput> = {}): OperationInput => ({
    externalParcelId: 'yal-AAA111', matchedProductSku: null, claimId: 'clm_000000000000000000abc',
    amount: 0, quantity: 1, productId: null, catalogProduct: null, flowmercePrice: 8900,
    feePayer: 'VENDOR', recipient: RECIPIENT, ...o,
  })

  beforeEach(() => { yal.state.parcels.push(stopdeskParcel()) })

  it("échange : point relais d'origine, adresse du centre, has_exchange, produit à reprendre, nom et téléphone de la réclamation", async () => {
    const body = await yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())
    expect(body).toEqual({
      order_id: 'FLW-CLM_000000000000000000ABC-ECH', from_wilaya_name: 'Alger',
      firstname: 'Ahmed', familyname: 'Benali', contact_phone: '0555123456', address: CENTER_ADDRESS,
      to_wilaya_name: 'Oran', to_commune_name: 'Oran', product_list: 'Nike Air Max 42',
      price: 0, do_insurance: false, declared_value: 8900, length: 30, width: 20, height: 12, weight: 2,
      freeshipping: true, is_stopdesk: true, stopdesk_id: 31001,
      has_exchange: true, product_to_collect: 'Nike Air Max 42',
    })
    // Les valeurs masquées du colis d'origine ne sont jamais reprises.
    expect(JSON.stringify(body)).not.toContain('****')
    expect(yal.state.requests.some((r) => r.url.pathname === '/v1/centers/31001')).toBe(true)
    expect(posts()).toHaveLength(0)
  })

  it("renvoi après réparation : point relais, pas d'échange, frais à la charge du client", async () => {
    const body = await yalidineAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput({ feePayer: 'CUSTOMER', amount: 500 }))
    expect(body).toMatchObject({
      order_id: 'FLW-CLM_000000000000000000ABC-REN', is_stopdesk: true, stopdesk_id: 31001, address: CENTER_ADDRESS,
      has_exchange: false, freeshipping: false, price: 500,
    })
    expect(body).not.toHaveProperty('product_to_collect')
  })

  it('colis d’origine livré à domicile → refus, sans lire de centre ni créer', async () => {
    Object.assign(yal.state.parcels[0], { is_stopdesk: 0, stopdesk_id: null })
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())).rejects.toBeInstanceOf(OperationInputError)
    await expect(yalidineAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput())).rejects.toThrow('point relais')
    expect(yal.state.requests.some((r) => r.url.pathname.startsWith('/v1/centers/'))).toBe(false)
    expect(posts()).toHaveLength(0)
  })

  it('point relais sans identifiant → refus', async () => {
    yal.state.parcels[0].stopdesk_id = null
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())).rejects.toThrow('Point relais du colis d’origine inconnu')
  })

  it('centre sans adresse : son nom ; ni adresse ni nom → refus ; centre introuvable → erreur Yalidine', async () => {
    Object.assign(yal.state.centers[0], { address: null })
    expect(await yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())).toMatchObject({ address: 'Agence Oran Centre' })

    Object.assign(yal.state.centers[0], { name: null })
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())).rejects.toThrow('Adresse du point relais introuvable')

    yal.state.centers.length = 0
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())).rejects.toBeInstanceOf(YalidineError)
    expect(posts()).toHaveLength(0)
  })

  it('destinataire : nom, prénom et téléphone exigés, adresse jamais demandée', async () => {
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ recipient: null }))).rejects.toBeInstanceOf(OperationInputError)
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ recipient: { ...RECIPIENT, lastName: '' } }))).rejects.toThrow('le nom et le téléphone')
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ recipient: { ...RECIPIENT, phone: '12' } }))).rejects.toThrow('Téléphone du destinataire invalide.')
    // Une adresse saisie malgré tout est ignorée : c'est celle du centre qui part.
    expect(await yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ recipient: { ...RECIPIENT, address: 'ailleurs' } })))
      .toMatchObject({ address: CENTER_ADDRESS })
  })

  it('noms absents du colis : traduits via /wilayas et /communes', async () => {
    Object.assign(yal.state.parcels[0], { from_wilaya_name: null, to_wilaya_name: null, to_commune_name: null, to_commune_id: 3102 })
    expect(await yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput()))
      .toMatchObject({ from_wilaya_name: 'Alger', to_wilaya_name: 'Oran', to_commune_name: 'Bir El Djir' })
  })

  it('dimensions inconnues → refus', async () => {
    yal.state.parcels[0].weight = null
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput())).rejects.toThrow('Dimensions ou poids')
  })

  it('champs numériques entiers (doc §3.1) : montants et dimensions arrondis, 0 accepté', async () => {
    Object.assign(yal.state.parcels[0], { length: 30.4, width: 0, height: 12.6, weight: 1.5 })
    const body = await yalidineAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput({ amount: 499.6, flowmercePrice: 8900.4 }))
    expect(body).toMatchObject({ price: 500, declared_value: 8900, length: 30, width: 0, height: 13, weight: 2 })
    for (const k of ['price', 'declared_value', 'length', 'width', 'height', 'weight'] as const) {
      expect(Number.isInteger(body[k])).toBe(true)
    }
  })

  it('montant ou valeur déclarée au-delà de 150000 DA (plafond de la doc) → refus, rien n’est créé', async () => {
    await expect(yalidineAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput({ amount: 150_001 }))).rejects.toThrow('150000 DA au plus')
    await expect(yalidineAdapter.buildOperation(CREDS, 'EXCHANGE', opInput({ flowmercePrice: 200_000 }))).rejects.toThrow('Valeur déclarée trop élevée')
    expect(await yalidineAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput({ amount: 150_000 }))).toMatchObject({ price: 150_000 })
    await expect(yalidineAdapter.buildOperation(CREDS, 'REPAIR_RESEND', opInput({ amount: -1 }))).rejects.toThrow('Montant à encaisser invalide')
    expect(posts()).toHaveLength(0)
  })

  it('remboursement et récupération : jamais construits chez Yalidine (étapes manuelles)', async () => {
    await expect(yalidineAdapter.buildOperation(CREDS, 'REFUND', opInput())).rejects.toBeInstanceOf(OperationInputError)
    await expect(yalidineAdapter.buildOperation(CREDS, 'REPAIR_PICKUP', opInput())).rejects.toBeInstanceOf(OperationInputError)
    await expect(yalidineAdapter.previewOperation(CREDS, 'REFUND', { externalParcelId: 'yal-AAA111', matchedProductSku: null })).rejects.toBeInstanceOf(OperationInputError)
    expect(posts()).toHaveLength(0)
  })
})

describe('création chez Yalidine', () => {
  const build = (type: 'EXCHANGE' | 'REPAIR_RESEND' = 'EXCHANGE') => yalidineAdapter.buildOperation(CREDS, type, {
    externalParcelId: 'yal-AAA111', matchedProductSku: null, claimId: 'clm_000000000000000000abc',
    amount: 0, quantity: 1, productId: null, catalogProduct: null, flowmercePrice: 8900, feePayer: 'VENDOR', recipient: RECIPIENT,
  })
  const ref = 'FLW-CLM_000000000000000000ABC-ECH'
  const annex = (tracking: string) => yalParcel({ tracking, order_id: ref, is_exchange: true, parcel_sub_type: 'exchange', last_status: 'En préparation' })

  beforeEach(() => { yal.state.parcels.push(stopdeskParcel()) })

  it('échange : un seul POST ; colis annexe retrouvé → colis retour (RETURN)', async () => {
    yal.state.exchangeAnnex[ref] = annex('yal-RET1')
    const created = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())
    expect(created).toEqual({
      parcels: [
        { role: 'NEW', externalParcelId: 'yal-NEW1', trackingNumber: 'yal-NEW1' },
        { role: 'RETURN', externalParcelId: 'yal-RET1', trackingNumber: 'yal-RET1' },
      ],
      deliveryPrice: null,
      returnPrice: null,
    })
    expect(posts()).toHaveLength(1)
    expect(posts()[0].body).toEqual([expect.objectContaining({ order_id: ref, has_exchange: true })])
    expect(lookups()).toHaveLength(1)
    expect(lookups()[0].url.searchParams.get('order_id')).toBe(ref)
  })

  it('colis annexe introuvable → suivi sur le colis principal seul', async () => {
    const created = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())
    expect(created.parcels).toEqual([{ role: 'NEW', externalParcelId: 'yal-NEW1', trackingNumber: 'yal-NEW1' }])
  })

  it('deux colis annexes (ambigu) → aucun retenu', async () => {
    yal.state.parcels.push(annex('yal-RET1'), annex('yal-RET2'))
    const created = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())
    expect(created.parcels.map((p) => p.role)).toEqual(['NEW'])
  })

  it('filtre is_exchange ignoré par Yalidine : le colis principal n’est jamais pris pour le retour', async () => {
    const real = yal.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.searchParams.get('is_exchange') === '1') {
        url.searchParams.delete('is_exchange') // l'API renvoie alors tous les colis de la commande
        return real(url, init)
      }
      return real(input, init)
    }))
    const created = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())
    expect(created.parcels.map((p) => p.role)).toEqual(['NEW'])
  })

  it('recherche du colis annexe en erreur → la création reste un succès', async () => {
    const real = yal.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input)).searchParams.get('is_exchange') === '1' ? Promise.reject(new TypeError('fetch failed')) : real(input, init)))
    const created = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())
    expect(created.parcels).toEqual([{ role: 'NEW', externalParcelId: 'yal-NEW1', trackingNumber: 'yal-NEW1' }])
  })

  it('renvoi : un seul colis, pas de recherche de colis annexe', async () => {
    const created = await yalidineAdapter.createOperation(CREDS, 'REPAIR_RESEND', await build('REPAIR_RESEND'))
    expect(created.parcels).toEqual([{ role: 'NEW', externalParcelId: 'yal-NEW1', trackingNumber: 'yal-NEW1' }])
    expect(lookups()).toHaveLength(0)
  })

  it('order_id non unique chez Yalidine (doc §3.1) : colis déjà créé par un premier envoi → repris, aucun POST', async () => {
    // Premier envoi abouti malgré un délai dépassé : le colis existe sous la référence par réclamation.
    yal.state.parcels.push(yalParcel({ tracking: 'yal-FIRST', order_id: ref, last_status: 'En préparation' }))
    const created = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())
    expect(created.parcels[0]).toEqual({ role: 'NEW', externalParcelId: 'yal-FIRST', trackingNumber: 'yal-FIRST' })
    expect(posts()).toHaveLength(0)
  })

  it("avant de créer : recherche sous l'order_id du nouveau colis ; un colis annexe seul ne compte pas", async () => {
    yal.state.parcels.push(annex('yal-RETOLD'))
    const created = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())
    expect(posts()).toHaveLength(1)
    expect(created.parcels[0].externalParcelId).toBe('yal-NEW1')
    const search = yal.state.requests.find((r) => r.url.pathname === '/v1/parcels' && r.method === 'GET' && !r.url.searchParams.has('is_exchange'))
    expect(search?.url.searchParams.get('order_id')).toBe('FLW-CLM_000000000000000000ABC-ECH')
  })

  it('plusieurs colis déjà sous cet order_id : refus, rien n’est créé', async () => {
    const ref = 'FLW-CLM_000000000000000000ABC-ECH'
    yal.state.parcels.push(
      yalParcel({ tracking: 'yal-D1', order_id: ref }),
      yalParcel({ tracking: 'yal-D2', order_id: ref }),
    )
    await expect(yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build())).rejects.toThrow('Plusieurs colis portent déjà')
    expect(posts()).toHaveLength(0)
  })

  it('recherche préalable en erreur : rien n’est créé (YalidineError)', async () => {
    const request = await build()
    yal.networkError()
    await expect(yalidineAdapter.createOperation(CREDS, 'EXCHANGE', request)).rejects.toMatchObject({ code: 'unreachable' })
    expect(posts()).toHaveLength(0)
  })

  it('refus de Yalidine pour ce colis → YalidineError avec son motif', async () => {
    const ref = 'FLW-CLM_000000000000000000ABC-ECH'
    yal.state.createResult[ref] = { success: false, message: 'Centre fermé' }
    const err = await yalidineAdapter.createOperation(CREDS, 'EXCHANGE', await build()).catch((e) => e)
    expect(err).toBeInstanceOf(YalidineError)
    expect(yalidineErrorMessage(err, 'create')).toBe('Yalidine a refusé la demande : Centre fermé')
    expect(lookups()).toHaveLength(0)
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
    expect(yalidineErrorMessage(new YalidineError('timeout'), 'create')).toContain('Statut incertain, vérification en cours.')
    expect(yalidineErrorMessage(new OperationInputError('x'), 'read')).toBe('x')
    expect(yalidineErrorMessage(new Error('boom'), 'read')).toBe('Une erreur est survenue. Réessayez.')
  })
})

// ── Statut logistique ────────────────────────────────────────────────────────

describe('statut logistique', () => {
  const NEW    = (s: string | null, isReturn = false) => ({ role: 'NEW' as const, rawStateName: s, isReturn })
  const RETURN = (s: string | null) => ({ role: 'RETURN' as const, rawStateName: s, isReturn: true })

  it('échange Yalidine sans colis retour connu : terminé quand le colis principal est livré', () => {
    expect(computeLogisticStatus('YALIDINE', 'EXCHANGE', [NEW('En préparation')])).toBe('CREATED')
    expect(computeLogisticStatus('YALIDINE', 'EXCHANGE', [NEW('En livraison')])).toBe('IN_PROGRESS')
    expect(computeLogisticStatus('YALIDINE', 'EXCHANGE', [NEW('Livré')])).toBe('COMPLETED')
    expect(computeLogisticStatus('YALIDINE', 'EXCHANGE', [NEW('Echange échoué')])).toBe('FAILED')
  })

  it('échange Yalidine avec colis retour : la règle commune (retour revenu chez le marchand)', () => {
    expect(computeLogisticStatus('YALIDINE', 'EXCHANGE', [NEW('Livré'), RETURN('Retour vers vendeur')])).toBe('IN_PROGRESS')
    expect(computeLogisticStatus('YALIDINE', 'EXCHANGE', [NEW('Livré'), RETURN('Retourné au vendeur')])).toBe('COMPLETED')
  })

  it('ZR inchangé : un échange sans colis retour n’est jamais terminé', () => {
    expect(computeLogisticStatus('ZR_EXPRESS', 'EXCHANGE', [NEW('livre')])).toBe('IN_PROGRESS')
  })

  it('réclamation : étape manuelle à faire, puis terminée', () => {
    expect(claimLogistics([{ type: 'REFUND', requestStatus: 'CREATED', logisticStatus: 'CREATED', manualStep: 'REFUND_PAID' }]))
      .toEqual({ key: 'CREATED', label: 'Remboursement à effectuer', tone: 'warning', type: 'REFUND' })
    expect(claimLogistics([{ type: 'REFUND', requestStatus: 'CREATED', logisticStatus: 'COMPLETED', manualStep: 'REFUND_PAID' }]))
      .toMatchObject({ key: 'COMPLETED', label: 'Remboursement terminé' })
    expect(claimLogistics([{ type: 'REPAIR_PICKUP', requestStatus: 'CREATED', logisticStatus: 'CREATED', manualStep: 'PRODUCT_RECEIVED' }]))
      .toMatchObject({ label: 'Produit à recevoir', tone: 'warning' })
    expect(claimLogistics([{ type: 'REPAIR_PICKUP', requestStatus: 'CREATED', logisticStatus: 'COMPLETED', manualStep: 'PRODUCT_RECEIVED' }]))
      .toMatchObject({ key: 'REPAIR_RETURNED' })
  })
})

// ── De bout en bout (operations.ts, base en mémoire) ─────────────────────────

describe('de bout en bout', () => {
  const VENDOR = 'vendorY'
  const OTHER  = 'vendorZ'
  const CLAIM  = 'clm_000000000000000000yal'

  function seed(aiDecision = 'Exchange', parcel: Partial<FakeYalParcel> = {}) {
    yal.state.parcels.push(stopdeskParcel(parcel))
    h.db.t.integrations.push({ id: 'intY', vendorId: VENDOR, provider: 'YALIDINE', isActive: true })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Ben Ali', customerPhone: '0555123456',
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'YALIDINE', externalParcelId: 'yal-AAA111', matchedProductSku: null, verificationStatus: 'VERIFIED' },
    })
  }

  const create = (o: Partial<Parameters<typeof createOperation>[0]> = {}) =>
    createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
      recipient: { firstName: 'Ahmed', lastName: 'Ben Ali', phone: '0555123456' }, ...o,
    })
  const confirm = (operationId: string, vendorId = VENDOR) =>
    confirmManualStep({ vendorId, userId: 'u1', claimId: CLAIM, operationId })

  describe('actions proposées', () => {
    const claim = (aiDecision: string, provider = 'YALIDINE', deliveryOperations: Parameters<typeof availableActions>[0]['deliveryOperations'] = []) =>
      ({ status: 'APPROVED', aiDecision, shipment: { provider, externalParcelId: 'p-1', verificationStatus: 'VERIFIED' }, deliveryOperations })

    it('Yalidine : échange automatique, remboursement et réparation étape 1 manuels', () => {
      expect(availableActions(claim('Exchange'), true)).toEqual(['EXCHANGE'])
      expect(availableActions(claim('Refund'), true)).toEqual(['REFUND'])
      expect(availableActions(claim('Repair'), true)).toEqual(['REPAIR_PICKUP'])
      expect(availableActions(claim('Refund'), false)).toEqual([])
    })

    it('« Renvoyer au client » une fois le produit reçu (étape manuelle confirmée)', () => {
      const pickup = (logisticStatus: string) => [{ type: 'REPAIR_PICKUP' as const, requestStatus: 'CREATED' as const, logisticStatus, updatedAt: new Date() }]
      expect(availableActions(claim('Repair', 'YALIDINE', pickup('CREATED')), true)).toEqual([])
      expect(availableActions(claim('Repair', 'YALIDINE', pickup('COMPLETED')), true)).toEqual(['REPAIR_RESEND'])
    })

    it('ZR inchangé', () => {
      expect(availableActions(claim('Refund', 'ZR_EXPRESS'), true)).toEqual(['REFUND'])
      expect(availableActions(claim('Repair', 'ZR_EXPRESS'), true)).toEqual(['REPAIR_PICKUP'])
    })
  })

  describe('échange', () => {
    it('fenêtre : nom et téléphone de la réclamation, sans champ adresse', async () => {
      seed()
      const res = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.draft.recipient).toEqual({ firstName: 'Ahmed', lastName: 'Ben Ali', phone: '0555123456' })
      expect(res.draft).not.toHaveProperty('manualStep')
    })

    it('colis d’origine à domicile : la fenêtre affiche le refus', async () => {
      seed('Exchange', { is_stopdesk: 0, stopdesk_id: null })
      expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: false, error: expect.stringContaining('point relais') })
    })

    it('création : PENDING puis CREATED, colis principal et colis retour enregistrés, un seul POST', async () => {
      seed()
      const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
      yal.state.exchangeAnnex[ref] = yalParcel({ tracking: 'yal-RET1', order_id: ref, is_exchange: true })
      expect(await create()).toEqual({ ok: true, operationId: expect.any(String) })
      expect(h.db.t.operations).toMatchObject([{ provider: 'YALIDINE', type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'CREATED', manualStep: null }])
      expect(h.db.t.parcels.map((p) => [p.role, p.externalParcelId])).toEqual([['NEW', 'yal-NEW1'], ['RETURN', 'yal-RET1']])
      expect(posts()).toHaveLength(1)
      expect(posts()[0].body).toEqual([expect.objectContaining({
        firstname: 'Ahmed', familyname: 'Ben Ali', contact_phone: '0555123456', address: CENTER_ADDRESS,
        is_stopdesk: true, stopdesk_id: 31001, has_exchange: true,
      })])
    })

    it('double clic simultané → une seule création chez Yalidine', async () => {
      seed()
      const [a, b] = await Promise.all([create(), create()])
      expect([a.ok, b.ok].sort()).toEqual([false, true])
      expect(((a.ok ? b : a) as { code: string }).code).toBe('busy')
      expect(posts()).toHaveLength(1)
      expect(h.db.t.operations).toHaveLength(1)
    })

    it('colis d’origine à domicile : refus avant toute écriture', async () => {
      seed('Exchange', { is_stopdesk: 0, stopdesk_id: null })
      expect(await create()).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('point relais') })
      expect(h.db.t.operations).toHaveLength(0)
      expect(posts()).toHaveLength(0)
    })

    it('refus Yalidine → FAILED avec motif, nouvelle tentative possible sur la même ligne', async () => {
      seed()
      const ref = `FLW-${CLAIM.toUpperCase()}-ECH`
      yal.state.createResult[ref] = { success: false, message: 'Centre fermé' }
      expect(await create()).toMatchObject({ ok: false, code: 'zr', error: 'Yalidine a refusé la demande : Centre fermé' })
      expect(h.db.t.operations).toMatchObject([{ requestStatus: 'FAILED', errorMessage: 'Yalidine a refusé la demande : Centre fermé' }])
      delete yal.state.createResult[ref]
      expect((await create()).ok).toBe(true)
      expect(h.db.t.operations).toHaveLength(1)
      expect(h.db.t.operations[0].requestStatus).toBe('CREATED')
    })
  })

  describe('remboursement (étape manuelle)', () => {
    it('fenêtre : aucun appel à Yalidine, identifiants non lus, montant = prix du produit', async () => {
      seed('Refund')
      const res = await prepareOperation(VENDOR, CLAIM, 'REFUND')
      expect(res).toMatchObject({ ok: true, draft: { manualStep: 'REFUND_PAID', amounts: { VENDOR: 8900, CUSTOMER: 8900 }, estimatedFees: null } })
      expect(res.ok && res.draft.recipient).toBeFalsy()
      expect(yal.state.requests).toHaveLength(0)
      expect(h.mockCreds).not.toHaveBeenCalled()
    })

    it('création : étape « à faire » enregistrée, aucun colis, aucun appel à Yalidine', async () => {
      seed('Refund')
      expect(await create({ type: 'REFUND', amount: 8900 })).toEqual({ ok: true, operationId: expect.any(String), manual: true })
      expect(h.db.t.operations).toMatchObject([{
        type: 'REFUND', provider: 'YALIDINE', requestStatus: 'CREATED', logisticStatus: 'CREATED',
        manualStep: 'REFUND_PAID', manualConfirmedAt: null, manualConfirmedById: null, amount: 8900, createdById: 'u1',
      }])
      expect(h.db.t.parcels).toHaveLength(0)
      expect(yal.state.requests).toHaveLength(0)
    })

    it('idempotente : double clic → une seule ligne ; nouvelle soumission → plus proposée', async () => {
      seed('Refund')
      const [a, b] = await Promise.all([create({ type: 'REFUND' }), create({ type: 'REFUND' })])
      expect([a.ok, b.ok].sort()).toEqual([false, true])
      expect(h.db.t.operations).toHaveLength(1)
      expect(await create({ type: 'REFUND' })).toMatchObject({ ok: false, code: 'not_allowed' })
    })

    it('« Remboursement effectué » : date et utilisateur enregistrés, opération terminée, une seule fois', async () => {
      seed('Refund')
      const res = await create({ type: 'REFUND' })
      const id  = (res as { operationId: string }).operationId
      expect(await confirm(id)).toEqual({ ok: true, operationId: id, type: 'REFUND' })
      const [op] = h.db.t.operations
      expect(op).toMatchObject({ logisticStatus: 'COMPLETED', manualConfirmedById: 'u1' })
      expect(op.manualConfirmedAt).toBeInstanceOf(Date)
      expect(op.completedAt).toBeInstanceOf(Date)
      expect(await confirm(id)).toEqual({ ok: false, code: 'already', error: 'Cette étape est déjà confirmée.' })
    })

    it('deux confirmations simultanées → une seule enregistrée', async () => {
      seed('Refund')
      const id = ((await create({ type: 'REFUND' })) as { operationId: string }).operationId
      const [a, b] = await Promise.all([confirm(id), confirm(id)])
      expect([a.ok, b.ok].sort()).toEqual([false, true])
    })

    it('isolation : autre marchand, opération d’une autre réclamation, opération non manuelle → refus', async () => {
      seed('Refund')
      const id = ((await create({ type: 'REFUND' })) as { operationId: string }).operationId
      expect(await confirm(id, OTHER)).toMatchObject({ ok: false, code: 'not_allowed' })

      h.db.t.operations.push({ id: 'op-foreign', claimId: 'clm_autre', type: 'REFUND', requestStatus: 'CREATED', manualStep: 'REFUND_PAID', manualConfirmedAt: null })
      expect(await confirm('op-foreign')).toMatchObject({ ok: false, code: 'not_allowed' })

      h.db.t.operations.push({ id: 'op-auto', claimId: CLAIM, type: 'EXCHANGE', requestStatus: 'CREATED', manualStep: null, manualConfirmedAt: null })
      expect(await confirm('op-auto')).toMatchObject({ ok: false, code: 'not_allowed' })
      expect(h.db.t.operations.find((o) => o.id === id)!.manualConfirmedAt).toBeNull()
    })

    it('vue de la réclamation : étape à confirmer, transporteur nommé, action manuelle signalée', async () => {
      seed('Refund')
      const before = await getClaimLogisticsView(CLAIM, VENDOR)
      expect(before).toMatchObject({ actions: ['REFUND'], manualActions: ['REFUND'], providerName: 'Yalidine', stopdeskOnly: true, catalogSearch: false })

      await create({ type: 'REFUND' })
      const view = await getClaimLogisticsView(CLAIM, VENDOR)
      expect(view.actions).toEqual([])
      expect(view.status).toMatchObject({ label: 'Remboursement à effectuer', tone: 'warning' })
      expect(view.operations).toMatchObject([{ type: 'REFUND', manualStep: 'REFUND_PAID', manualConfirmedAt: null, canConfirm: true, logisticStatus: 'CREATED', parcels: [] }])

      // Un admin consulte sans pouvoir confirmer.
      expect((await getClaimLogisticsView(CLAIM, null)).operations[0].canConfirm).toBe(false)
    })
  })

  describe('réparation', () => {
    it('étape 1 manuelle (« Produit reçu »), puis étape 2 automatique en point relais', async () => {
      seed('Repair')
      const pickup = await create({ type: 'REPAIR_PICKUP', amount: 999 })
      expect(pickup).toMatchObject({ ok: true, manual: true })
      expect(h.db.t.operations[0]).toMatchObject({ type: 'REPAIR_PICKUP', manualStep: 'PRODUCT_RECEIVED', amount: 0 })
      // Tant que le produit n'est pas reçu, pas de renvoi.
      expect(await create({ type: 'REPAIR_RESEND' })).toMatchObject({ ok: false, code: 'not_allowed' })

      expect(await confirm((pickup as { operationId: string }).operationId)).toMatchObject({ ok: true, type: 'REPAIR_PICKUP' })
      expect(yal.state.requests).toHaveLength(0)

      expect(await create({ type: 'REPAIR_RESEND', amount: 500, feePayer: 'CUSTOMER' })).toMatchObject({ ok: true })
      expect(posts()).toHaveLength(1)
      expect(posts()[0].body).toEqual([expect.objectContaining({ order_id: expect.stringMatching(/^FLW-.+-REN$/), is_stopdesk: true, stopdesk_id: 31001, has_exchange: false, price: 500 })])
      expect(lookups()).toHaveLength(0)
      expect(h.db.t.operations.find((o) => o.type === 'REPAIR_RESEND')).toMatchObject({ requestStatus: 'CREATED', manualStep: null })
    })
  })

  it('aucune donnée client ni token dans les journaux', async () => {
    seed()
    await create()
    const logged = allLogged()
    expect(logged).not.toContain(FAKE_API_TOKEN)
    expect(logged).not.toContain('0555123456')
    expect(logged).not.toContain('Ben Ali')
    expect(logged).not.toContain(CENTER_ADDRESS)
  })
})

describe('historique d’un colis (suivi sans webhook)', () => {
  it('GET /histories : dates à l’heure d’Alger, entrées illisibles écartées, statuts de retour de la doc', async () => {
    yal.state.histories['yal-AAA111'] = [
      { status: 'Expédié',             date_status: '2026-12-05 11:00:00', reason: null },
      { status: 'Tentative échouée',   date_status: '2026-12-05 12:00:00', reason: 'Client ne répond pas' },
      { status: 'Echèc livraison',     date_status: '2026-12-05 14:00:00', reason: 'Client absent' },
      { status: 'Retour vers vendeur', date_status: '2026-12-06 09:30:00', reason: null },
      { status: 'Centre',              date_status: 'pas une date',        reason: null },
    ] as never
    expect(await yalidineAdapter.fetchParcelHistory!(CREDS, 'yal-AAA111')).toEqual([
      { rawStatus: 'Expédié',             isReturn: false, occurredAt: new Date('2026-12-05T10:00:00Z') },
      // Tentative ratée : en cours. Echèc livraison : premier statut du retour (doc §4e).
      { rawStatus: 'Tentative échouée',   isReturn: false, occurredAt: new Date('2026-12-05T11:00:00Z') },
      { rawStatus: 'Echèc livraison',     isReturn: true,  occurredAt: new Date('2026-12-05T13:00:00Z') },
      { rawStatus: 'Retour vers vendeur', isReturn: true,  occurredAt: new Date('2026-12-06T08:30:00Z') },
    ])
    expect(yal.state.requests.map((r) => r.url.pathname)).toEqual(['/v1/histories/yal-AAA111'])
  })
})

// ── Colis retour d'échange recherché après coup (suivi) ──────────────────────

describe('findExchangeReturnParcel — recherche du colis retour après la création', () => {
  const find = (main = 'yal-NEWX') => yalidineAdapter.findExchangeReturnParcel!(CREDS, main)
  const mainParcel = () => yalParcel({ tracking: 'yal-NEWX', order_id: 'CMD-1-ECH', has_exchange: 1, last_status: 'Expédié' })
  const annexParcel = (tracking: string, o: Partial<FakeYalParcel> = {}) =>
    yalParcel({ tracking, order_id: 'CMD-1-ECH', is_exchange: true, ...o })

  it('relit le colis principal pour son order_id, puis prend l’unique colis annexe', async () => {
    yal.state.parcels.push(mainParcel(), annexParcel('yal-ANX1'))
    expect(await find()).toEqual({ role: 'RETURN', externalParcelId: 'yal-ANX1', trackingNumber: 'yal-ANX1' })
    expect(yal.state.requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual(['GET /v1/parcels/yal-NEWX', 'GET /v1/parcels'])
    expect(lookups()[0].url.searchParams.get('order_id')).toBe('CMD-1-ECH')
  })

  it('parcel_sub_type « exchange » vaut colis annexe (même sans is_exchange)', async () => {
    yal.state.parcels.push(mainParcel())
    const annex = annexParcel('yal-ANX2', { is_exchange: false, parcel_sub_type: 'Exchange' })
    const fetchMock = vi.fn(yal.fetch)
      .mockImplementationOnce(yal.fetch) // GET /parcels/yal-NEWX
      .mockImplementationOnce(async () => new Response(JSON.stringify({ has_more: false, data: [annex], links: {} }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await find()).toEqual({ role: 'RETURN', externalParcelId: 'yal-ANX2', trackingNumber: 'yal-ANX2' })
  })

  it('aucun ou plusieurs colis annexes : null', async () => {
    yal.state.parcels.push(mainParcel())
    expect(await find()).toBeNull()
    yal.state.parcels.push(annexParcel('yal-ANX3'), annexParcel('yal-ANX4'))
    expect(await find()).toBeNull()
  })

  it('colis principal sans order_id : null, sans seconde requête', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-NEWX', order_id: '' as unknown as string }))
    expect(await find()).toBeNull()
    expect(lookups()).toHaveLength(0)
  })

  it('erreur Yalidine : levée (le suivi la compte et décide)', async () => {
    yal.state.parcels.push(mainParcel())
    yal.respond({ status: 401 })
    await expect(find()).rejects.toMatchObject({ code: 'unauthorized' })
  })
})
