import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeZr, parcel, FAKE_SECRET, FAKE_TENANT } from './fake-zr'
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

import {
  availableActions,
  createOperation,
  defaultFeePayer,
  prepareOperation,
  searchCatalog,
  PENDING_STALE_MS,
} from '@/lib/delivery/operations'
import { ZrExpressError } from '@/lib/delivery/zr-express/client'
import { zrErrorMessage } from '@/lib/delivery/zr-express/operations'

let zr: ReturnType<typeof createFakeZr>
const VENDOR = 'vendorA'
const CLAIM  = 'clm_000000000000000000abc'

function seed(overrides: { aiDecision?: string; status?: string; parcelOverrides?: Parameters<typeof parcel>[0]; reason?: string } = {}) {
  const p = parcel({
    canBeReturned: true, returnPrice: 400, deliveryType: 'home', weight: { weight: 2 },
    deliveryAddress: { cityTerritoryId: 'city-16', districtTerritoryId: 'district-1601', hubId: 'hub-1' },
    orderedProducts: [{ productId: 'p1', productName: 'Nike Air Max', productSku: 'NK-AM-42', quantity: 1, unitPrice: 0, dimensions: { length: 30, width: 20, height: 12 } }],
    ...overrides.parcelOverrides,
  })
  zr.parcels.push(p)
  h.db.t.integrations.push({ id: 'int1', vendorId: VENDOR, provider: 'ZR_EXPRESS', isActive: true })
  h.db.t.claims.push({
    id: CLAIM, vendorId: VENDOR, status: overrides.status ?? 'APPROVED', aiDecision: overrides.aiDecision ?? 'Exchange',
    mlInput: { Return_Reason: overrides.reason ?? 'Produit défectueux' }, description: '',
    prediction: { productPrice: 8900 },
    shipment: { provider: 'ZR_EXPRESS', externalParcelId: p.id, matchedProductSku: 'NK-AM-42' },
  })
  return p
}

const create = (o: Partial<Parameters<typeof createOperation>[0]> = {}) =>
  createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', ...o })

beforeEach(() => {
  vi.clearAllMocks()
  h.db = createFakeDb()
  zr = createFakeZr()
  vi.stubGlobal('fetch', vi.fn(zr.fetch))
  h.mockCreds.mockResolvedValue({ ok: true, credentials: { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT } })
  h.mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllGlobals())

const allLogged = () =>
  JSON.stringify([...h.mockLog.info.mock.calls, ...h.mockLog.warn.mock.calls, ...h.mockLog.error.mock.calls])

describe('quand proposer une action', () => {
  const base = {
    status: 'APPROVED', aiDecision: 'Exchange',
    shipment: { provider: 'ZR_EXPRESS', externalParcelId: 'p' }, deliveryOperations: [],
  }
  it('approuvée + colis ZR + intégration active → action de la décision', () => {
    expect(availableActions(base, true)).toEqual(['EXCHANGE'])
    expect(availableActions({ ...base, aiDecision: 'Refund' }, true)).toEqual(['REFUND'])
    expect(availableActions({ ...base, aiDecision: 'Repair' }, true)).toEqual(['REPAIR_PICKUP'])
  })
  it('sinon rien : marchand sans ZR, non approuvée, sans colis, refus', () => {
    expect(availableActions(base, false)).toEqual([])
    expect(availableActions({ ...base, status: 'PENDING' }, true)).toEqual([])
    expect(availableActions({ ...base, shipment: { provider: 'ZR_EXPRESS', externalParcelId: null } }, true)).toEqual([])
    expect(availableActions({ ...base, shipment: null }, true)).toEqual([])
    expect(availableActions({ ...base, aiDecision: 'Reject' }, true)).toEqual([])
  })
  it('déjà créée : plus de bouton ; échouée : nouvelle tentative', () => {
    const op = (requestStatus: 'PENDING' | 'CREATED' | 'FAILED', updatedAt = new Date()) =>
      ({ type: 'EXCHANGE' as const, requestStatus, logisticStatus: null, updatedAt })
    expect(availableActions({ ...base, deliveryOperations: [op('CREATED')] }, true)).toEqual([])
    expect(availableActions({ ...base, deliveryOperations: [op('PENDING')] }, true)).toEqual([])
    expect(availableActions({ ...base, deliveryOperations: [op('FAILED')] }, true)).toEqual(['EXCHANGE'])
    const stale = new Date(Date.now() - PENDING_STALE_MS - 1000)
    expect(availableActions({ ...base, deliveryOperations: [op('PENDING', stale)] }, true)).toEqual(['EXCHANGE'])
  })
  it('« Renvoyer au client » seulement quand l’étape 1 est terminée', () => {
    const repair = { ...base, aiDecision: 'Repair' }
    const pickup = (logisticStatus: string) =>
      ({ type: 'REPAIR_PICKUP' as const, requestStatus: 'CREATED' as const, logisticStatus, updatedAt: new Date() })
    expect(availableActions({ ...repair, deliveryOperations: [pickup('IN_PROGRESS')] }, true)).toEqual([])
    expect(availableActions({ ...repair, deliveryOperations: [pickup('COMPLETED')] }, true)).toEqual(['REPAIR_RESEND'])
  })
  it('payeur des frais : marchand pour un défaut ou une erreur, client sinon', () => {
    expect(defaultFeePayer('Produit défectueux')).toBe('VENDOR')
    expect(defaultFeePayer('Erreur de commande vendeur')).toBe('VENDOR')
    expect(defaultFeePayer('Mauvaise taille')).toBe('CUSTOMER')
    expect(defaultFeePayer("Changement d'avis")).toBe('CUSTOMER')
    expect(defaultFeePayer(null)).toBe('CUSTOMER')
  })
})

describe('fenêtre de confirmation', () => {
  it('échange : produit réclamé présélectionné, montant 0 (marchand) ou returnPrice (client)', async () => {
    seed()
    const res = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(res).toEqual({
      ok: true,
      draft: {
        type: 'EXCHANGE',
        products: [{ productId: 'p1', name: 'Nike Air Max', sku: 'NK-AM-42' }],
        preselectedProductId: 'p1',
        defaultFeePayer: 'VENDOR',
        amounts: { VENDOR: 0, CUSTOMER: 400 },
        amountEditable: true,
        estimatedFees: 400,
      },
    })
    // Aucune écriture, aucune création chez ZR.
    expect(h.db.businessWrites()).toBe(0)
    expect(zr.callsTo('exchange')).toHaveLength(0)
  })
  it('remboursement : prix Flowmerce prérempli, frais = tarif de livraison', async () => {
    seed({ aiDecision: 'Refund', reason: 'Mauvaise taille' })
    const res = await prepareOperation(VENDOR, CLAIM, 'REFUND')
    expect(res.ok && res.draft).toMatchObject({ amounts: { VENDOR: 8900, CUSTOMER: 8900 }, estimatedFees: 600, defaultFeePayer: 'CUSTOMER' })
  })
  it('tarif introuvable → estimation indisponible (null), sans échec', async () => {
    seed({ aiDecision: 'Refund' })
    zr.setRate({ autre: 'forme' })
    const res = await prepareOperation(VENDOR, CLAIM, 'REFUND')
    expect(res.ok && res.draft.estimatedFees).toBeNull()
  })
  it('canBeReturned === false (colis livré) : la fenêtre s’ouvre quand même, ZR décidera', async () => {
    seed({ parcelOverrides: { canBeReturned: false } })
    expect((await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).ok).toBe(true)
  })
  it('réclamation d’un autre marchand → introuvable', async () => {
    seed()
    expect(await prepareOperation('vendorB', CLAIM, 'EXCHANGE')).toEqual({ ok: false, error: 'Réclamation introuvable.' })
  })
})

describe('création, idempotente', () => {
  it('échange créé : PENDING puis CREATED, deux colis enregistrés, un seul appel ZR', async () => {
    seed()
    const res = await create({ amount: 400, feePayer: 'CUSTOMER' })
    expect(res.ok).toBe(true)
    expect(zr.callsTo('exchange')).toHaveLength(1)
    const [op] = h.db.t.operations
    expect(op).toMatchObject({ type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'CREATED', amount: 400, feePayer: 'CUSTOMER', deliveryPrice: 600, returnPrice: 400, createdById: 'u1' })
    expect(h.db.t.parcels.map((p) => p.role).sort()).toEqual(['NEW', 'RETURN'])
    expect(zr.callsTo('exchange')[0].body).toMatchObject({ amount: 400, weight: { weight: 2 }, hubId: 'hub-1' })
  })

  it('double clic simultané → une seule création chez ZR', async () => {
    seed()
    const [a, b] = await Promise.all([create(), create()])
    expect(zr.callsTo('exchange')).toHaveLength(1)
    expect([a.ok, b.ok].sort()).toEqual([false, true])
    const refused = (a.ok ? b : a) as { ok: false; code: string }
    expect(refused.code).toBe('busy')
    expect(h.db.t.operations).toHaveLength(1)
  })

  it('soumission répétée après création → aucun nouvel appel ZR', async () => {
    seed()
    expect((await create()).ok).toBe(true)
    const again = await create()
    expect(again).toMatchObject({ ok: false, code: 'not_allowed' })
    expect(zr.callsTo('exchange')).toHaveLength(1)
  })

  it('échec ZR → FAILED avec message, puis nouvelle tentative autorisée (une ligne)', async () => {
    seed()
    zr.fail({ kind: 'status', status: 400, on: 'exchange', body: { title: 'Validation failed', errors: { 'orderedProducts[0].unitPrice': ['must be > 0'] } } })
    const first = await create()
    expect(first).toMatchObject({ ok: false, code: 'zr' })
    expect((first as { error: string }).error).toContain('HTTP 400')
    expect((first as { error: string }).error).toContain('unitPrice')
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })

    zr.fail(null)
    expect((await create()).ok).toBe(true)
    expect(h.db.t.operations).toHaveLength(1)
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'CREATED', errorMessage: null })
  })

  it('ZR injoignable à la création → FAILED, nouvelle tentative possible', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange' })
    expect(await create()).toMatchObject({ ok: false, error: 'ZR Express est injoignable. Réessayez.' })
    expect(h.db.t.operations[0].requestStatus).toBe('FAILED')
    expect(availableActions(await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }) as never, true)).toEqual(['EXCHANGE'])
  })

  it('délai dépassé à la création : le message demande de vérifier dans ZR avant de réessayer', () => {
    expect(zrErrorMessage(new ZrExpressError('timeout'), 'create')).toMatch(/vérifiez dans votre espace ZR/)
    expect(zrErrorMessage(new ZrExpressError('timeout'), 'read')).not.toMatch(/vérifiez/)
  })

  it('canBeReturned === false ne bloque pas : l’échange est demandé à ZR', async () => {
    seed({ parcelOverrides: { canBeReturned: false } })
    expect((await create()).ok).toBe(true)
    expect(zr.callsTo('exchange')).toHaveLength(1)
  })

  it('ZR refuse l’échange (422) : son motif est affiché, opération FAILED, nouvelle tentative possible', async () => {
    seed({ parcelOverrides: { canBeReturned: false } })
    zr.fail({ kind: 'status', status: 422, on: 'exchange', body: { detail: 'Parcel cannot be exchanged' } })
    expect(await create()).toMatchObject({ ok: false, code: 'zr', error: 'ZR a refusé la demande (HTTP 422) : Parcel cannot be exchanged' })
    expect(h.db.t.operations[0].requestStatus).toBe('FAILED')
    expect(h.db.t.parcels).toHaveLength(0)
  })

  it('clé refusée (401) → intégration marquée à reconnecter, aucune ligne', async () => {
    seed()
    zr.fail({ kind: 'status', status: 401, on: 'detail' })
    expect(await create()).toMatchObject({ ok: false, code: 'zr' })
    expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, 'ZR_EXPRESS')
    expect(h.db.businessWrites()).toBe(0)
  })

  it('remboursement : POST /parcels/refund, isReturned, montant rendu', async () => {
    seed({ aiDecision: 'Refund' })
    expect((await create({ type: 'REFUND', amount: 8900 })).ok).toBe(true)
    expect(zr.callsTo('refund')[0].body).toMatchObject({ isReturned: true, amount: 8900 })
    expect(h.db.t.parcels).toEqual([expect.objectContaining({ role: 'RETURN', trackingNumber: expect.stringMatching(/^RFD-/) })])
  })

  it('réparation, étape 1 : montant forcé à 0', async () => {
    seed({ aiDecision: 'Repair' })
    expect((await create({ type: 'REPAIR_PICKUP', amount: 5000 })).ok).toBe(true)
    expect(zr.callsTo('refund')[0].body).toMatchObject({ isReturned: true, amount: 0 })
  })

  it('réparation, étape 2 : POST /parcels, sans contrôle canBeReturned', async () => {
    seed({ aiDecision: 'Repair', parcelOverrides: { canBeReturned: false } })
    h.db.t.operations.push({
      id: 'op-pickup', claimId: CLAIM, provider: 'ZR_EXPRESS', type: 'REPAIR_PICKUP', requestStatus: 'CREATED',
      logisticStatus: 'COMPLETED', amount: 0, feePayer: 'VENDOR', updatedAt: new Date(),
    })
    expect((await create({ type: 'REPAIR_RESEND', amount: 0 })).ok).toBe(true)
    const body = zr.callsTo('create')[0].body as Record<string, unknown>
    expect(body).not.toHaveProperty('originalParcelId')
    expect(body).not.toHaveProperty('stateId')
    expect(h.db.t.parcels).toEqual([expect.objectContaining({ role: 'NEW', trackingNumber: expect.stringMatching(/^SND-/) })])
  })

  it('aucune donnée client ni clé dans les journaux', async () => {
    seed()
    await create()
    zr.fail({ kind: 'status', status: 400, on: 'exchange', body: { detail: '+213555123456 invalide' } })
    h.db.t.operations[0].requestStatus = 'FAILED'
    await create()
    const logged = allLogged()
    expect(logged).not.toContain(FAKE_SECRET)
    expect(logged).not.toContain('+213555123456')
    expect(logged).not.toContain('Client Réel')
  })
})

describe('catalogue', () => {
  it('recherche dans le catalogue ZR du marchand', async () => {
    seed()
    zr.catalog.push({ id: 'p9', name: 'Nike Air Max 43', sku: 'NK-43', price: 9500, dimensions: { length: 31, width: 21, height: 13 } })
    const res = await searchCatalog(VENDOR, CLAIM, 'air max')
    expect(res.ok && res.products[0]).toMatchObject({ productId: 'p9', price: 9500, length: 31 })
  })
})
