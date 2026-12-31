import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeZr, parcel, FAKE_SECRET, FAKE_TENANT } from './fake-zr'
import { createFakeDb, type FakeDb } from './fake-db'

const h = vi.hoisted(() => ({
  db:                 null as unknown as FakeDb,
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockLog:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  mockRateLimit:      vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ get prisma() { return h.db.prisma } }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: h.mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: h.mockMarkUnverified }))
vi.mock('@/lib/logger', () => ({ log: h.mockLog }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.mockRateLimit }))

import {
  availableActions,
  confirmManualStep,
  createOperation,
  defaultFeePayer,
  prepareOperation,
  searchCatalog,
  isRetryable,
  isUncertain,
  reconcileClaimOperations,
  reconcileUncertainOperations,
  PENDING_STALE_MS,
  UNCERTAIN_MESSAGE,
  UNCERTAIN_RECHECK_MS,
} from '@/lib/delivery/operations'
import { operationExternalId } from '@/lib/delivery/zr-express/operation-bodies'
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
    shipment: { provider: 'ZR_EXPRESS', externalParcelId: p.id, matchedProductSku: 'NK-AM-42', verificationStatus: 'VERIFIED' },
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
  h.mockRateLimit.mockResolvedValue(true)
})
afterEach(() => vi.unstubAllGlobals())

const allLogged = () =>
  JSON.stringify([...h.mockLog.info.mock.calls, ...h.mockLog.warn.mock.calls, ...h.mockLog.error.mock.calls])

describe('quand proposer une action', () => {
  const base = {
    status: 'APPROVED', aiDecision: 'Exchange',
    shipment: { provider: 'ZR_EXPRESS', externalParcelId: 'p', verificationStatus: 'VERIFIED' }, deliveryOperations: [],
  }
  it('approuvée + colis ZR + intégration active → action de la décision', () => {
    expect(availableActions(base, true)).toEqual(['EXCHANGE'])
    expect(availableActions({ ...base, aiDecision: 'Refund' }, true)).toEqual(['REFUND'])
    expect(availableActions({ ...base, aiDecision: 'Repair' }, true)).toEqual(['REPAIR_PICKUP'])
  })
  it('sinon rien : marchand sans ZR, non approuvée, sans colis, refus', () => {
    expect(availableActions(base, false)).toEqual([])
    expect(availableActions({ ...base, status: 'PENDING' }, true)).toEqual([])
    expect(availableActions({ ...base, shipment: { provider: 'ZR_EXPRESS', externalParcelId: null, verificationStatus: 'VERIFIED' } }, true)).toEqual([])
    expect(availableActions({ ...base, shipment: null }, true)).toEqual([])
    expect(availableActions({ ...base, aiDecision: 'Reject' }, true)).toEqual([])
  })
  it('déjà créée : plus de bouton ; échec certain : nouvelle tentative ; issue inconnue : AUCUNE relance libre', () => {
    const op = (requestStatus: 'PENDING' | 'CREATED' | 'FAILED' | 'UNKNOWN', updatedAt = new Date()) =>
      ({ type: 'EXCHANGE' as const, requestStatus, logisticStatus: null, updatedAt })
    expect(availableActions({ ...base, deliveryOperations: [op('CREATED')] }, true)).toEqual([])
    expect(availableActions({ ...base, deliveryOperations: [op('PENDING')] }, true)).toEqual([])
    expect(availableActions({ ...base, deliveryOperations: [op('FAILED')] }, true)).toEqual(['EXCHANGE'])
    expect(availableActions({ ...base, deliveryOperations: [op('UNKNOWN')] }, true)).toEqual([])
    // PENDING abandonnée : issue inconnue, plus reprenable librement.
    const stale = new Date(Date.now() - PENDING_STALE_MS - 1000)
    expect(availableActions({ ...base, deliveryOperations: [op('PENDING', stale)] }, true)).toEqual([])
    expect(isUncertain(op('PENDING', stale), new Date())).toBe(true)
    expect(isUncertain(op('UNKNOWN'), new Date())).toBe(true)
    expect(isUncertain(op('PENDING'), new Date())).toBe(false)
    expect(isRetryable(op('UNKNOWN'))).toBe(false)
  })
  it('colis d’origine non VERIFIED (non vérifié, introuvable…) : aucune opération proposée', () => {
    for (const verificationStatus of ['UNVERIFIED', 'PARCEL_NOT_FOUND', 'PARCEL_NOT_DELIVERED', 'PARCEL_RETURNED']) {
      expect(availableActions({ ...base, shipment: { ...base.shipment, verificationStatus } }, true)).toEqual([])
    }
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

  it('ZR injoignable à la création → UNKNOWN « Statut incertain », aucune relance libre', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange' })
    expect(await create()).toEqual({ ok: false, code: 'uncertain', error: UNCERTAIN_MESSAGE })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN', errorMessage: 'Statut incertain, vérification en cours.' })
    expect(availableActions(await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }) as never, true)).toEqual([])
  })

  it('délai dépassé à la création : jamais « Réessayez »', () => {
    expect(zrErrorMessage(new ZrExpressError('timeout'), 'create')).toBe('ZR Express n’a pas répondu à temps. Statut incertain, vérification en cours.')
    expect(zrErrorMessage(new ZrExpressError('timeout'), 'create')).not.toMatch(/Réessayez|réessayer/)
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

  it('remboursement à 0 : message clair, rien d’enregistré ni de demandé à ZR', async () => {
    seed({ aiDecision: 'Refund' })
    expect(await create({ type: 'REFUND', amount: 0 })).toEqual({
      ok: false, code: 'invalid', error: 'Indiquez le montant à rendre au client : ZR Express refuse un remboursement à 0 DA.',
    })
    expect(zr.callsTo('refund')).toHaveLength(0)
    expect(h.db.businessWrites()).toBe(0)
  })

  it.each([
    ['errors en tableau',  { title: 'Conflict', errors: [{ code: 'InsufficientFunds', description: 'Balance 120 is too low' }] }],
    ['errors en objet',    { errors: { InsufficientFunds: ['x'] } }],
    ['titre avec espaces', { title: 'Insufficient funds' }],
  ])('solde ZR insuffisant (409, %s) : message en français, puis nouvelle tentative possible', async (_label, body) => {
    seed({ aiDecision: 'Refund' })
    zr.fail({ kind: 'status', status: 409, on: 'refund', body })
    const error = 'Votre solde ZR Express est insuffisant pour cette opération. Rechargez votre compte ZR, puis réessayez.'
    expect(await create({ type: 'REFUND', amount: 8900 })).toEqual({ ok: false, code: 'zr', error })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED', errorMessage: error })
    zr.fail(null)
    expect((await create({ type: 'REFUND', amount: 8900 })).ok).toBe(true)
    expect(h.db.t.operations).toHaveLength(1)
  })

  it('autre refus 409 : motif de ZR affiché tel quel', async () => {
    seed({ aiDecision: 'Refund' })
    zr.fail({ kind: 'status', status: 409, on: 'refund', body: { detail: 'Parcel already refunded' } })
    expect(await create({ type: 'REFUND', amount: 8900 }))
      .toMatchObject({ ok: false, error: 'ZR a refusé la demande (HTTP 409) : Parcel already refunded' })
  })

  it('réparation : étape 1 manuelle sans aucun appel à ZR, « Produit reçu », puis renvoi créé chez ZR', async () => {
    seed({ aiDecision: 'Repair' })
    const draft = await prepareOperation(VENDOR, CLAIM, 'REPAIR_PICKUP')
    expect(draft).toMatchObject({ ok: true, draft: { manualStep: 'PRODUCT_RECEIVED', amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: false } })
    const res = await create({ type: 'REPAIR_PICKUP', amount: 5000 })
    // Pas de `notifyCustomer` : aucun message n'annonce un livreur au client.
    expect(res).toEqual({ ok: true, operationId: expect.any(String), manual: true })
    expect(zr.calls).toHaveLength(0)
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'CREATED', logisticStatus: 'CREATED', manualStep: 'PRODUCT_RECEIVED', amount: 0 })
    expect(await create({ type: 'REPAIR_RESEND', amount: 0 })).toMatchObject({ ok: false, code: 'not_allowed' })

    const operationId = (res as { operationId: string }).operationId
    expect((await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId })).ok).toBe(true)
    expect((await create({ type: 'REPAIR_RESEND', amount: 0 })).ok).toBe(true)
    expect(zr.callsTo('create')).toHaveLength(1)
    expect(zr.callsTo('refund')).toHaveLength(0)
  })

  it('réparation déjà refusée par ZR (montant 0, avant cette correction) : reprise en étape manuelle', async () => {
    seed({ aiDecision: 'Repair' })
    h.db.t.operations.push({
      id: 'op-pickup', claimId: CLAIM, provider: 'ZR_EXPRESS', type: 'REPAIR_PICKUP', requestStatus: 'FAILED',
      logisticStatus: null, amount: 0, feePayer: 'VENDOR', updatedAt: new Date(), createdAt: new Date(),
      errorMessage: 'ZR a refusé la demande (HTTP 400) : Amount must be greater to zero', externalReference: `FLW-${CLAIM}-PCK`,
    })
    expect(await create({ type: 'REPAIR_PICKUP' })).toMatchObject({ ok: true, operationId: 'op-pickup', manual: true })
    expect(h.db.t.operations).toHaveLength(1)
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'CREATED', manualStep: 'PRODUCT_RECEIVED', errorMessage: null })
    expect(zr.calls).toHaveLength(0)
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

// ── C2 : issue inconnue, recherche avant toute relance, rattachement ─────────

describe('issue inconnue chez ZR (aucun doublon)', () => {
  const REF = operationExternalId(CLAIM, 'EXCHANGE')
  const op = () => h.db.t.operations[0]
  const age = (ms: number) => { op().updatedAt = new Date(Date.now() - ms) }
  const searches = () => zr.callsTo('search').filter((c) => (c.body as { advancedFilter?: { value?: string } })?.advancedFilter?.value === REF)

  it('référence déterministe (réclamation + type) envoyée comme externalId et enregistrée', async () => {
    seed()
    expect((await create()).ok).toBe(true)
    expect(REF).toBe(`FLW-${CLAIM}-ECH`)
    expect(zr.callsTo('exchange')[0].body).toMatchObject({ externalId: REF })
    expect(op()).toMatchObject({ externalReference: REF })
    expect(operationExternalId(CLAIM, 'REFUND')).toBe(`FLW-${CLAIM}-RMB`)
    expect(operationExternalId(CLAIM, 'REPAIR_PICKUP')).toBe(`FLW-${CLAIM}-PCK`)
    expect(operationExternalId(CLAIM, 'REPAIR_RESEND')).toBe(`FLW-${CLAIM}-REN`)
  })

  it.each([
    ['délai dépassé', { kind: 'hang' as const }],
    ['réseau', { kind: 'network' as const }],
    ['5xx', { kind: 'status' as const, status: 503 }],
  ])('%s APRÈS traitement chez ZR → UNKNOWN ; un second clic ne recrée rien', async (_, failure) => {
    seed()
    zr.fail({ ...failure, on: 'exchange', afterProcessing: true })
    const res = await create()
    expect(res).toEqual({ ok: false, code: 'uncertain', error: 'Statut incertain, vérification en cours.' })
    expect(JSON.stringify(res)).not.toMatch(/Réessayez/)
    expect(op().requestStatus).toBe('UNKNOWN')
    expect(zr.callsTo('exchange')).toHaveLength(1)

    zr.fail(null)
    expect(await create()).toEqual({ ok: false, code: 'uncertain', error: UNCERTAIN_MESSAGE })
    expect(zr.callsTo('exchange')).toHaveLength(1)
    expect(h.db.t.parcels).toHaveLength(0)
  }, 60_000)

  it('vérification : opération trouvée chez ZR → rattachée (CREATED, deux colis), jamais recréée', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange', afterProcessing: true })
    await create()
    zr.fail(null)

    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([op().id])
    expect(zr.callsTo('exchange')).toHaveLength(1)
    expect(searches()).toHaveLength(1)
    expect(op()).toMatchObject({ requestStatus: 'CREATED', logisticStatus: 'CREATED', errorMessage: null })
    expect(h.db.t.parcels.map((p) => [p.role, p.operationId]).sort()).toEqual([['NEW', op().id], ['RETURN', op().id]])
    expect(h.mockRateLimit).toHaveBeenCalledWith(`delivery-reconcile:${CLAIM}`, 10, 10 * 60_000)

    // Plus rien d'incertain : aucun nouvel appel.
    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([])
    expect(searches()).toHaveLength(1)
  })

  it('vérification : introuvable → reste UNKNOWN pendant le délai de grâce, puis FAILED ; la relance cherche d’abord', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange' })            // jamais arrivée chez ZR
    await create()
    zr.fail(null)

    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([])
    expect(op().requestStatus).toBe('UNKNOWN')

    age(UNCERTAIN_RECHECK_MS + 1000)
    await reconcileClaimOperations(VENDOR, CLAIM)
    expect(op()).toMatchObject({ requestStatus: 'FAILED', errorMessage: 'Opération introuvable chez ZR Express : vous pouvez la relancer.' })
    expect(availableActions(await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }) as never, true)).toEqual(['EXCHANGE'])

    const before = searches().length
    expect((await create()).ok).toBe(true)
    expect(searches().length).toBe(before + 1)              // recherche AVANT la création
    expect(zr.callsTo('exchange')).toHaveLength(2)          // 1re jamais arrivée, 2e créée
    expect(op().requestStatus).toBe('CREATED')
  })

  it('relance d’une FAILED alors que l’opération existe chez ZR → rattachée, aucun second appel de création', async () => {
    seed()
    zr.fail({ kind: 'status', status: 504, on: 'exchange', afterProcessing: true })
    await create()
    zr.fail(null)
    // Ligne marquée FAILED (ex. ancienne version, ou passage manuel) : la relance cherche d'abord.
    op().requestStatus = 'FAILED'

    expect(await create()).toEqual({ ok: true, operationId: op().id })
    expect(zr.callsTo('exchange')).toHaveLength(1)
    expect(op().requestStatus).toBe('CREATED')
    expect(h.db.t.parcels).toHaveLength(2)
    expect(h.mockLog.info).toHaveBeenCalledWith('delivery.operation_attached', expect.objectContaining({ operationId: op().id }))
  })

  it('échec certain (4xx) → FAILED ; la relance cherche, ne trouve rien, puis crée', async () => {
    seed()
    zr.fail({ kind: 'status', status: 400, on: 'exchange', body: { title: 'Validation failed' } })
    expect(await create()).toMatchObject({ ok: false, code: 'zr' })
    expect(op().requestStatus).toBe('FAILED')
    zr.fail(null)
    expect((await create()).ok).toBe(true)
    expect(searches()).toHaveLength(1)
    expect(zr.callsTo('exchange')).toHaveLength(2)
  })

  it('relance : recherche ZR en échec → FAILED avec message de lecture, aucune création', async () => {
    seed()
    zr.fail({ kind: 'status', status: 400, on: 'exchange' })
    await create()
    zr.fail({ kind: 'status', status: 500, on: 'search' })
    const res = await create()
    expect(res).toMatchObject({ ok: false, code: 'zr' })
    expect(zr.callsTo('exchange')).toHaveLength(1)
    expect(op().requestStatus).toBe('FAILED')
  })

  it('relance : plusieurs colis pour la même référence → refus explicite, aucune création', async () => {
    seed()
    zr.fail({ kind: 'status', status: 400, on: 'exchange' })
    await create()
    zr.fail(null)
    zr.parcels.push(parcel({ externalId: REF, isReturn: false }), parcel({ externalId: REF, isReturn: false }))
    const res = await create()
    expect(res).toMatchObject({ ok: false, code: 'zr' })
    expect((res as { error: string }).error).toMatch(/Plusieurs colis/)
    expect(zr.callsTo('exchange')).toHaveLength(1)
  })

  it('écriture en base échouée APRÈS création → UNKNOWN (pas FAILED), puis rattachée par la vérification', async () => {
    seed()
    const createMany = h.db.prisma.deliveryParcel.createMany
    h.db.prisma.deliveryParcel.createMany = async () => { throw new Error('db down') }
    expect(await create()).toEqual({ ok: false, code: 'uncertain', error: UNCERTAIN_MESSAGE })
    expect(op().requestStatus).toBe('UNKNOWN')
    expect(h.mockLog.error).toHaveBeenCalledWith('delivery.operation_persist_failed', expect.objectContaining({ operationId: op().id }))

    h.db.prisma.deliveryParcel.createMany = createMany
    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([op().id])
    expect(zr.callsTo('exchange')).toHaveLength(1)
    expect(h.db.t.parcels).toHaveLength(2)
  })

  it('deux vérifications simultanées : rattachée une seule fois (colis non doublés)', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange', afterProcessing: true })
    await create()
    zr.fail(null)
    const [a, b] = await Promise.all([reconcileClaimOperations(VENDOR, CLAIM), reconcileClaimOperations(VENDOR, CLAIM)])
    expect([...a, ...b]).toEqual([op().id])
    expect(h.db.t.parcels).toHaveLength(2)
  })

  it('vérification bornée au marchand : un autre marchand ne déclenche rien', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange', afterProcessing: true })
    await create()
    zr.fail(null)
    const before = zr.calls.length
    expect(await reconcileClaimOperations('vendorB', CLAIM)).toEqual([])
    expect(zr.calls.length).toBe(before)
    expect(op().requestStatus).toBe('UNKNOWN')
  })

  it('limite de débit atteinte : aucune requête au transporteur', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange', afterProcessing: true })
    await create()
    zr.fail(null)
    h.mockRateLimit.mockResolvedValue(false)
    const before = zr.calls.length
    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([])
    expect(zr.calls.length).toBe(before)
  })

  it('PENDING abandonnée (processus interrompu) : vérifiée comme une issue inconnue', async () => {
    seed()
    zr.fail({ kind: 'network', on: 'exchange', afterProcessing: true })
    await create()
    zr.fail(null)
    op().requestStatus = 'PENDING'
    age(PENDING_STALE_MS + 1000)
    const res = await reconcileUncertainOperations()
    expect(res).toEqual({ checked: 1, attached: [op().id], failed: 0 })
    expect(op().requestStatus).toBe('CREATED')
    expect(zr.callsTo('exchange')).toHaveLength(1)
  })

  it('tâche planifiée : ignore les PENDING récentes (création en cours)', async () => {
    seed()
    h.db.t.operations.push({
      id: 'op-live', claimId: CLAIM, provider: 'ZR_EXPRESS', type: 'EXCHANGE', requestStatus: 'PENDING',
      externalReference: REF, createdAt: new Date(), updatedAt: new Date(),
    })
    expect(await reconcileUncertainOperations()).toEqual({ checked: 0, attached: [], failed: 0 })
    expect(zr.calls).toHaveLength(0)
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
