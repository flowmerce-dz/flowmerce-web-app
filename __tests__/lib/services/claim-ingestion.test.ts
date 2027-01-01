import { describe, it, expect, vi, beforeEach } from 'vitest'

/** Ce que la boutique voit du client (readCustomerActivity). */
const activity = { totalClaims: 0, refusalPoints: 0, totalRefusals: 0, distinctVendors: 1 }

const mockClaim = {
  id: 'claim-1',
  vendorId: 'vendor-1',
  orderId: 'order-1',
  customerName: 'Client Test',
  customerEmail: 'client@example.com',
  customerPhone: null,
  productName: 'Produit Test',
  type: 'EXCHANGE',
  status: 'PENDING',
  fraudScore: 0,
  aiDecision: null,
  aiScore: null,
  mlFailed: false,
  mlAttempts: 0,
  prediction: {},
  mlInput: null,
  source: 'API',
  createdAt: new Date(),
  updatedAt: new Date(),
}

const mockPolicyData = {
  id: 'policy-1',
  vendorId: 'vendor-1',
  maxClaimDays: 14,
  acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'],
  validationMode: 'MANUAL' as const,
  nonRefundableCategories: [],
  exchangeOnlyCategories: [],
  acceptedReturnReasons: [],
  fraudScoreThreshold: 70,
  fraudReturnThreshold: 4,
  allowRefusalOnDelivery: false,
  partialRefundEnabled: false,
  partialRefundRules: null,
  processingDays: 5,
  createdAt: new Date(),
  updatedAt: new Date(),
}

const baseInput = {
  vendor: { id: 'vendor-1', companyName: 'Ma Boutique' },
  orderId: 'order-1',
  customerName: 'Client Test',
  customerEmail: 'client@example.com',
  customerPhone: null,
  productName: 'Produit Test',
  description: 'Description',
  type: 'EXCHANGE' as const,
  source: 'API' as const,
  prediction: {},
}

const mockPrisma = {
  $transaction: vi.fn(),
  claim: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    // Transition de statut conditionnelle : `applyMLDecision` n'écrit le statut
    // que si la réclamation est encore PENDING (idempotence de la reprise).
    updateMany: vi.fn(),
  },
  returnPolicy: {
    findUnique: vi.fn(),
  },
  apiKey: {
    update: vi.fn(),
  },
}

const mockFraudScore = {
  readCustomerActivity: vi.fn(),
  isKnownCustomer: vi.fn(() => true),
  computeFraudScore: vi.fn(),
  recordClaim: vi.fn().mockResolvedValue(undefined),
  // Sans retour expliqué (discount 0), le score ajusté est le score brut : on
  // délègue au `computeFraudScore` simulé pour que les tests existants gardent
  // leur sens. Les cas d'ajustement sont couverts plus bas.
  computeAdjustedFraudScore: vi.fn((record: { totalClaims: number }, discount: number) => {
    const raw = mockFraudScore.computeFraudScore(record) as number
    return {
      rawScore:            raw,
      adjustedScore:       discount > 0 ? Math.max(raw - discount * 5, 0) : raw,
      pastReturns:         record.totalClaims,
      adjustedPastReturns: Math.max(record.totalClaims - discount, 0),
    }
  }),
}

const mockExplain = vi.fn()

const mockML = {
  callMLPredict: vi.fn(),
}

const mockReturnPolicy = {
  checkReturnPolicy: vi.fn(),
}

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/fraud-score', () => mockFraudScore)
vi.mock('@/lib/services/product-issues', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/product-issues')>()),
  explainCustomerPastReturns: (...args: unknown[]) => mockExplain(...args),
}))
vi.mock('@/lib/services/ml', () => mockML)
vi.mock('@/lib/services/return-policy', () => mockReturnPolicy)
const mockNotification = {
  notifyCustomer:       vi.fn().mockResolvedValue(undefined),
  notifyVendorNewClaim: vi.fn().mockResolvedValue(undefined),
}
vi.mock('@/lib/services/notification', () => mockNotification)
// after() exige un contexte de requête Next, absent en test : le callback est
// exécuté immédiatement pour que la notification reste observable.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))
const mockLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
vi.mock('@/lib/logger', () => ({ log: mockLog }))
vi.mock('@/lib/telegram/notify', () => ({ telegramNotifyVendorNewClaim: vi.fn().mockResolvedValue(undefined) }))
// Interrupteur ML modifiable par test : activé par défaut pour les scénarios ML.
const mockEnv = { ML_ENABLED: 'true' }
vi.mock('@/lib/env', () => ({ env: mockEnv }))

describe('ingestClaim', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockEnv.ML_ENABLED = 'true'
    // Par défaut, la transition de statut aboutit : la réclamation était bien
    // encore PENDING. Les tests d'idempotence renvoient explicitement count: 0.
    mockPrisma.claim.updateMany.mockResolvedValue({ count: 1 })
    mockExplain.mockResolvedValue({ discount: 0, explained: [] })
  })

  it('crée un claim basique sans payload ML', async () => {
    mockFraudScore.readCustomerActivity.mockResolvedValue(activity)
    mockFraudScore.computeFraudScore.mockReturnValue(0)

    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      const tx = {
        claim: {
          updateMany: mockPrisma.claim.updateMany,
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue(mockClaim),
        },
        claimDecisionEvent: { create: vi.fn() },
      }
      return cb(tx)
    })

    const { ingestClaim } = await import('@/lib/services/claim-ingestion')
    const result = await ingestClaim(baseInput)

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.claim.status).toBe('PENDING')
      expect(result.claim.aiDecision).toBeNull()
      expect(result.claim.autoApproved).toBe(false)
      expect(result.claim.autoRejected).toBe(false)
    }
    // Score vu par la boutique qui reçoit la réclamation, comptée dans la même transaction.
    expect(mockFraudScore.readCustomerActivity).toHaveBeenCalledWith({ email: 'client@example.com', phone: null }, 'vendor-1')
    expect(mockFraudScore.recordClaim).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ claim: expect.anything() }), { email: 'client@example.com', phone: null },
    )
  })

  it('enregistre l’accord d’entraînement et le dossier client compté', async () => {
    mockFraudScore.readCustomerActivity.mockResolvedValue(activity)
    mockFraudScore.computeFraudScore.mockReturnValue(0)
    mockFraudScore.recordClaim.mockResolvedValue('dossier-1')
    const create = vi.fn().mockResolvedValue(mockClaim)
    mockPrisma.$transaction.mockImplementation(async (cb: any) =>
      cb({ claim: { findFirst: vi.fn().mockResolvedValue(null), create } }))

    const { ingestClaim } = await import('@/lib/services/claim-ingestion')
    const acceptedAt = new Date()
    await ingestClaim({ ...baseInput, dataTrainingConsentAt: acceptedAt })
    await ingestClaim(baseInput)

    expect(create.mock.calls.map(([{ data }]) => [data.dataTrainingConsentAt, data.fraudRecordId])).toEqual([
      [acceptedAt, 'dossier-1'], [null, 'dossier-1'],
    ])
  })

  describe('notification WhatsApp du vendeur', () => {
    function stubCreation(created: Record<string, unknown>) {
      mockFraudScore.readCustomerActivity.mockResolvedValue(activity)
      mockFraudScore.computeFraudScore.mockReturnValue(0)
      mockPrisma.$transaction.mockImplementation(async (cb: any) =>
        cb({
          claim: {
            updateMany: mockPrisma.claim.updateMany,
            findFirst:  vi.fn().mockResolvedValue(null),
            create:     vi.fn().mockResolvedValue(created),
          },
          claimDecisionEvent:  { create: vi.fn() },
        }),
      )
    }

    it('prévient le vendeur à la création, avec le motif lu dans mlInput', async () => {
      stubCreation({ ...mockClaim, mlInput: { Return_Reason: 'Produit défectueux' } })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim(baseInput)

      expect(mockNotification.notifyVendorNewClaim).toHaveBeenCalledTimes(1)
      expect(mockNotification.notifyVendorNewClaim).toHaveBeenCalledWith({
        claimId:      'claim-1',
        vendorId:     'vendor-1',
        orderId:      'order-1',
        customerName: 'Client Test',
        returnReason: 'Produit défectueux',
        type:         'EXCHANGE',
      })
    })

    it('retombe sur le motif écrit dans la description', async () => {
      stubCreation({ ...mockClaim, description: 'Motif : Mauvaise taille — Détails : trop petit' })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim(baseInput)

      expect(mockNotification.notifyVendorNewClaim.mock.calls[0][0].returnReason).toBe('Mauvaise taille')
    })

    it('sans motif reconnaissable, transmet null (le modèle retombe sur le type)', async () => {
      stubCreation({ ...mockClaim, description: 'Rien de structuré' })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim(baseInput)

      expect(mockNotification.notifyVendorNewClaim.mock.calls[0][0].returnReason).toBeNull()
    })

    it('ne prévient pas le vendeur d’une réclamation refusée d’office (masquée pour lui)', async () => {
      stubCreation({ ...mockClaim, status: 'REJECTED', aiDecision: 'Reject', policyRejected: true })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim({
        ...baseInput,
        policyViolation: { code: 'DEADLINE', message: 'Délai dépassé', notify: true },
      })

      expect(mockNotification.notifyVendorNewClaim).not.toHaveBeenCalled()
      expect(mockNotification.notifyCustomer).toHaveBeenCalledTimes(1)
    })

    it('un échec de la notification vendeur ne fait pas échouer la création', async () => {
      stubCreation(mockClaim)
      mockNotification.notifyVendorNewClaim.mockRejectedValueOnce(new Error('boom'))

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim(baseInput)

      expect(result.ok).toBe(true)
    })

    it('Telegram : le vendeur est prévenu une fois la réclamation créée', async () => {
      stubCreation(mockClaim)
      const { telegramNotifyVendorNewClaim } = await import('@/lib/telegram/notify')

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim(baseInput)

      expect(telegramNotifyVendorNewClaim).toHaveBeenCalledTimes(1)
      expect(telegramNotifyVendorNewClaim).toHaveBeenCalledWith(mockClaim.id, { autoApplied: false })
    })

    it('Telegram : un échec ne fait pas échouer la création', async () => {
      stubCreation(mockClaim)
      const { telegramNotifyVendorNewClaim } = await import('@/lib/telegram/notify')
      vi.mocked(telegramNotifyVendorNewClaim).mockRejectedValueOnce(new Error('boom'))

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim(baseInput)

      expect(result.ok).toBe(true)
    })

    it('Telegram : rien pour une réclamation refusée d’office', async () => {
      stubCreation({ ...mockClaim, status: 'REJECTED', aiDecision: 'Reject', policyRejected: true })
      const { telegramNotifyVendorNewClaim } = await import('@/lib/telegram/notify')

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim({
        ...baseInput,
        policyViolation: { code: 'DEADLINE', message: 'Délai dépassé', notify: true },
      })

      expect(telegramNotifyVendorNewClaim).not.toHaveBeenCalled()
    })
  })

  it('détecte un doublon via (vendorId, orderId)', async () => {
    mockFraudScore.readCustomerActivity.mockResolvedValue(activity)
    mockFraudScore.computeFraudScore.mockReturnValue(0)

    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      const tx = {
        claim: {
          updateMany: mockPrisma.claim.updateMany,
          findFirst: vi.fn().mockResolvedValue({ id: 'existing-claim' }),
          create: vi.fn(),
        },
        claimDecisionEvent: { create: vi.fn() },
      }
      return cb(tx)
    })

    const { ingestClaim } = await import('@/lib/services/claim-ingestion')
    const result = await ingestClaim(baseInput)

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('DUPLICATE_CLAIM')
    }
  })

  describe('avec payload ML', () => {
    beforeEach(() => {
      mockFraudScore.readCustomerActivity.mockResolvedValue(activity)
      mockFraudScore.computeFraudScore.mockReturnValue(0)

      mockPrisma.$transaction.mockImplementation(async (cb: any) => {
        const tx = {
          claim: {
          updateMany: mockPrisma.claim.updateMany,
            findFirst: vi.fn().mockResolvedValue(null),
            // La claim créée reflète les données envoyées — notamment `type`,
            // que la décision relit depuis la ligne persistée (et non depuis
            // l'input) pour partager exactement le même code que la reprise.
            create: vi.fn().mockImplementation(async ({ data }: any) => ({
              ...mockClaim,
              ...data,
            })),
          },
        claimDecisionEvent: { create: vi.fn() },
        }
        return cb(tx)
      })
    })

    it('auto-approuve si ML dit Exchange/Repair et validationMode=AI_AUTO', async () => {
      mockPrisma.returnPolicy.findUnique.mockResolvedValue({ ...mockPolicyData, validationMode: 'AI_AUTO' })
      mockML.callMLPredict.mockResolvedValue({
        ok: true,
        prediction: {
          resolution: {
            prediction: 'Exchange',
            probabilities: { Exchange: 0.9, Repair: 0.1, Reject: 0 },
          },
        },
      })
      mockPrisma.claim.update.mockResolvedValue({ ...mockClaim, status: 'APPROVED', aiDecision: 'Exchange' })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, mlPayload: { some: 'data' } })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.autoApproved).toBe(true)
        expect(result.claim.status).toBe('APPROVED')
      }
    })

    it('AI_AUTO : colis avec signalement → transmis à la décision, reste PENDING', async () => {
      mockPrisma.returnPolicy.findUnique.mockResolvedValue({ ...mockPolicyData, validationMode: 'AI_AUTO' })
      mockML.callMLPredict.mockResolvedValue({
        ok: true,
        prediction: {
          resolution: {
            prediction: 'Exchange',
            probabilities: { Exchange: 0.9, Repair: 0.1, Reject: 0 },
          },
        },
      })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({
        ...baseInput,
        mlPayload: { some: 'data' },
        shipment: {
          provider: 'ZR_EXPRESS', externalParcelId: 'parcel-1', trackingNumber: 'T', externalOrderId: 'order-1',
          matchedProductSku: 'SKU-A', matchedProductName: 'A', deliveredAt: new Date(),
          verificationStatus: 'VERIFIED', flags: ['PHONE_MISMATCH'], verifiedAt: new Date(),
        },
      })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.autoApproved).toBe(false)
        expect(result.claim.status).toBe('PENDING')
      }
      expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
    })

    it('AI_AUTO : téléphone non vérifié → transmis à la décision, reste PENDING', async () => {
      mockPrisma.returnPolicy.findUnique.mockResolvedValue({ ...mockPolicyData, validationMode: 'AI_AUTO' })
      mockML.callMLPredict.mockResolvedValue({
        ok: true,
        prediction: {
          resolution: {
            prediction: 'Exchange',
            probabilities: { Exchange: 0.9, Repair: 0.1, Reject: 0 },
          },
        },
      })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, mlPayload: { some: 'data' }, customerPhoneVerified: false })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.autoApproved).toBe(false)
        expect(result.claim.status).toBe('PENDING')
      }
      expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
    })

    it("n'auto-approuve JAMAIS un remboursement (type=REFUND), même en AI_AUTO", async () => {
      mockPrisma.returnPolicy.findUnique.mockResolvedValue({ ...mockPolicyData, validationMode: 'AI_AUTO' })
      mockReturnPolicy.checkReturnPolicy.mockReturnValue({ ok: true, forceExchange: false })
      mockML.callMLPredict.mockResolvedValue({
        ok: true,
        prediction: {
          resolution: {
            prediction: 'Repair',
            probabilities: { Repair: 0.8, Exchange: 0.2, Reject: 0 },
          },
        },
      })
      mockPrisma.claim.update.mockResolvedValue({ ...mockClaim, status: 'PENDING', aiDecision: 'Repair' })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, type: 'REFUND', mlPayload: { some: 'data' } })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.status).toBe('PENDING')
        expect(result.claim.aiDecision).toBe('Repair')
        expect(result.claim.autoApproved).toBe(false)
        expect(result.claim.autoRejected).toBe(false)
        expect(mockPrisma.claim.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ aiDecision: 'Repair' }) }),
        )
      }
    })

    it('auto-rejette un ref (REFUND) si ML prédit Reject', async () => {
      mockPrisma.returnPolicy.findUnique.mockResolvedValue({ ...mockPolicyData, validationMode: 'AI_AUTO' })
      mockML.callMLPredict.mockResolvedValue({
        ok: true,
        prediction: {
          resolution: {
            prediction: 'Reject',
            probabilities: { Reject: 0.95, Exchange: 0.05, Repair: 0 },
          },
        },
      })
      mockPrisma.claim.update.mockResolvedValue({ ...mockClaim, status: 'REJECTED', aiDecision: 'Reject' })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, type: 'REFUND', mlPayload: { some: 'data' } })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.status).toBe('REJECTED')
        expect(result.claim.autoRejected).toBe(true)
        expect(result.claim.aiDecision).toBe('Reject')
      }
    })

    it('auto-rejette si ML prédit Reject', async () => {
      mockPrisma.returnPolicy.findUnique.mockResolvedValue(mockPolicyData)
      mockML.callMLPredict.mockResolvedValue({
        ok: true,
        prediction: {
          resolution: {
            prediction: 'Reject',
            probabilities: { Reject: 0.95, Exchange: 0.05, Repair: 0 },
          },
        },
      })
      mockPrisma.claim.update.mockResolvedValue({ ...mockClaim, status: 'REJECTED', aiDecision: 'Reject' })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, mlPayload: { some: 'data' } })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.autoRejected).toBe(true)
        expect(result.claim.status).toBe('REJECTED')
        expect(result.claim.aiDecision).toBe('Reject')
      }
    })

    it("n'appelle pas le ML quand ML_ENABLED n'est pas \"true\", même en AI_AUTO", async () => {
      mockEnv.ML_ENABLED = 'false'
      mockPrisma.returnPolicy.findUnique.mockResolvedValue({ ...mockPolicyData, validationMode: 'AI_AUTO' })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const { notifyCustomer } = await import('@/lib/services/notification')
      const result = await ingestClaim({ ...baseInput, mlPayload: { some: 'data' } })

      expect(mockML.callMLPredict).not.toHaveBeenCalled()
      // Ni mlFailed ni mlAttempts écrits, aucune transition de statut.
      expect(mockPrisma.claim.update).not.toHaveBeenCalled()
      expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
      // Pas de décision à la création : le client est prévenu que sa demande
      // est en cours de traitement ; la décision partira quand le marchand tranchera.
      expect(notifyCustomer).toHaveBeenCalledTimes(1)
      expect(notifyCustomer).toHaveBeenCalledWith(expect.objectContaining({ status: 'PENDING', aiDecision: null }))
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.status).toBe('PENDING')
        expect(result.claim.type).toBe('EXCHANGE')
        expect(result.claim.aiDecision).toBeNull()
        expect(result.claim.autoApproved).toBe(false)
        expect(result.claim.autoRejected).toBe(false)
      }
    })

    it('date de livraison : enregistrée, et la décision compte les jours depuis elle', async () => {
      const ilYA = (jours: number) => new Date(Date.now() - jours * 86_400_000)
      const deliveryDate = ilYA(2)
      const create = vi.fn(async ({ data }: any) => ({ ...mockClaim, ...data }))
      mockPrisma.$transaction.mockImplementation(async (cb: any) =>
        cb({
          claim: {
            updateMany: mockPrisma.claim.updateMany,
            findFirst:  vi.fn().mockResolvedValue(null),
            create,
          },
          claimDecisionEvent:  { create: vi.fn() },
        }),
      )
      mockPrisma.returnPolicy.findUnique.mockResolvedValue(mockPolicyData)
      mockReturnPolicy.checkReturnPolicy.mockReturnValue({ ok: true, forceExchange: false })
      mockML.callMLPredict.mockResolvedValue({
        ok: true,
        prediction: { resolution: { prediction: 'Repair', probabilities: { Repair: 0.9 } } },
      })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim({
        ...baseInput, type: 'REFUND', orderDate: ilYA(22), deliveryDate, mlPayload: { some: 'data' },
      })

      expect(create.mock.calls[0][0].data.deliveryDate).toEqual(deliveryDate)
      expect(mockReturnPolicy.checkReturnPolicy).toHaveBeenCalledWith(
        expect.anything(), expect.objectContaining({ daysToReturn: 2 }), { categoryRules: true },
      )
    })

    it('marque mlFailed si le ML échoue', async () => {
      mockPrisma.returnPolicy.findUnique.mockResolvedValue(mockPolicyData)
      mockML.callMLPredict.mockResolvedValue({
        ok: false,
        timedOut: true,
        error: 'Request timed out',
        retryable: true,
        attempts: 3,
      })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, mlPayload: { some: 'data' } })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.claim.aiDecision).toBeNull()
        expect(result.claim.autoApproved).toBe(false)
        expect(result.claim.autoRejected).toBe(false)
      }
    })
  })

  // ── Colis du transporteur (ZR Express) ────────────────────────────────────
  describe('colis du transporteur et unicité par produit', () => {
    const shipment = {
      provider:           'ZR_EXPRESS' as const,
      externalParcelId:   'parcel-1',
      trackingNumber:     'ZR-TRK-1',
      externalOrderId:    'order-1',
      matchedProductSku:  'SKU-A',
      matchedProductName: 'Produit A',
      deliveredAt:        new Date('2026-12-01T10:00:00Z'),
      verificationStatus: 'VERIFIED' as const,
      flags:              [] as ('PHONE_MISMATCH' | 'PRODUCT_NOT_MATCHED')[],
      verifiedAt:         new Date('2026-12-06T10:00:00Z'),
    }

    function stubTx(findFirstResult: unknown, createImpl?: () => Promise<unknown>) {
      const tx = {
        claim: {
          updateMany: mockPrisma.claim.updateMany,
          findFirst:  vi.fn<(arg: any) => Promise<unknown>>().mockResolvedValue(findFirstResult),
          create:     vi.fn<(arg: any) => Promise<unknown>>(createImpl ?? (async () => mockClaim)),
        },
        claimDecisionEvent:  { create: vi.fn() },
      }
      mockFraudScore.readCustomerActivity.mockResolvedValue(activity)
      mockFraudScore.computeFraudScore.mockReturnValue(0)
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx))
      return tx
    }

    it('orderLineKeyFor : vide sans colis ou sans SKU, zr:<colis>:<SKU> sinon', async () => {
      const { orderLineKeyFor } = await import('@/lib/services/claim-ingestion')
      expect(orderLineKeyFor(null)).toBe('')
      expect(orderLineKeyFor(undefined)).toBe('')
      expect(orderLineKeyFor({ ...shipment, matchedProductSku: null })).toBe('')
      expect(orderLineKeyFor({ ...shipment, externalParcelId: null })).toBe('')
      expect(orderLineKeyFor(shipment)).toBe('zr:parcel-1:SKU-A')
    })

    it('sans colis : clé vide, dédup sur la commande comme avant, aucun colis créé', async () => {
      const tx = stubTx(null)
      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim(baseInput)

      expect(tx.claim.findFirst.mock.calls[0][0].where).toEqual({
        vendorId: 'vendor-1', orderId: 'order-1', orderLineKey: '',
      })
      const data = tx.claim.create.mock.calls[0][0].data
      expect(data.orderLineKey).toBe('')
      expect(data).not.toHaveProperty('shipment')
    })

    it('avec colis et SKU : clé par produit, colis créé dans la même transaction', async () => {
      const tx = stubTx(null)
      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim({ ...baseInput, shipment })

      expect(tx.claim.findFirst.mock.calls[0][0].where.orderLineKey).toBe('zr:parcel-1:SKU-A')
      const data = tx.claim.create.mock.calls[0][0].data
      expect(data.orderLineKey).toBe('zr:parcel-1:SKU-A')
      expect(data.shipment).toEqual({ create: shipment })
    })

    it('même produit déjà réclamé : DUPLICATE_CLAIM de portée « product »', async () => {
      stubTx({ id: 'existing-claim' })
      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, shipment })
      expect(result).toEqual({
        ok: false, code: 'DUPLICATE_CLAIM', scope: 'product', existingClaimId: 'existing-claim',
      })
    })

    it('soumission simultanée : la violation d’index unique (P2002) donne aussi un doublon', async () => {
      stubTx(null, async () => { throw Object.assign(new Error('Unique constraint'), { code: 'P2002' }) })
      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      expect(await ingestClaim({ ...baseInput, shipment })).toMatchObject({ ok: false, scope: 'product' })
      expect(await ingestClaim(baseInput)).toMatchObject({ ok: false, scope: 'order' })
    })

    it('colis sans produit identifié : clé vide, une seule réclamation non rattachée par commande', async () => {
      const tx = stubTx(null)
      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim({
        ...baseInput,
        shipment: { ...shipment, matchedProductSku: null, matchedProductName: null, flags: ['PRODUCT_NOT_MATCHED'] },
      })
      expect(tx.claim.create.mock.calls[0][0].data.orderLineKey).toBe('')
    })
  })

  describe('ajustement du score par problème produit', () => {
    let created: Record<string, any>

    beforeEach(() => {
      created = {}
      mockPrisma.returnPolicy.findUnique.mockResolvedValue(null)
      mockML.callMLPredict.mockResolvedValue({ ok: false, error: 'off', timedOut: false, attempts: 1 })
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb({
        claim: {
          updateMany: mockPrisma.claim.updateMany,
          findFirst:  vi.fn().mockResolvedValue(null),
          create: vi.fn(async ({ data }: { data: Record<string, any> }) => {
            created = data
            return { ...mockClaim, ...data }
          }),
        },
        claimDecisionEvent:  { create: vi.fn() },
      }))
    })

    it('sans retour expliqué : score brut, aucune trace d’ajustement', async () => {
      mockFraudScore.readCustomerActivity.mockResolvedValue({ ...activity, totalClaims: 4 })
      mockFraudScore.computeFraudScore.mockReturnValue(20)

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      await ingestClaim({ ...baseInput, mlPayload: { Return_Reason: 'Mauvaise taille' } })

      expect(mockExplain).toHaveBeenCalledWith('client@example.com', null)
      expect(created.fraudScore).toBe(20)
      expect(created.mlInput.Fraud_Score).toBe(20)
      expect(created.mlInput.Customer_Past_Returns).toBe(4)
      expect(created.mlInput.Is_Suspicious).toBe(1)   // 4 >= seuil 4
      expect(mockLog.info).not.toHaveBeenCalledWith('claim_ingestion.fraud_adjusted', expect.anything())
    })

    it('ajuste Fraud_Score et Is_Suspicious, garde Customer_Past_Returns réel, et trace', async () => {
      mockFraudScore.readCustomerActivity.mockResolvedValue({ ...activity, totalClaims: 4 })
      mockFraudScore.computeFraudScore.mockReturnValue(20)
      mockExplain.mockResolvedValue({
        discount: 2,
        explained: [
          { claimId: 'c-own',   vendorId: 'vendor-1', productKey: 'nike air', reason: 'Mauvaise taille',    confidence: 'high', discount: 1 },
          { claimId: 'c-other', vendorId: 'vendor-2', productKey: 'x',        reason: 'Produit défectueux', confidence: 'high', discount: 1 },
        ],
      })

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim({ ...baseInput, mlPayload: { Return_Reason: 'Mauvaise taille' } })

      // Le payload ML garde son contrat : mêmes clés, Return_Reason intact.
      expect(created.mlInput.Return_Reason).toBe('Mauvaise taille')
      expect(created.mlInput.Customer_Past_Returns).toBe(4)   // fait réel
      expect(created.mlInput.Is_Suspicious).toBe(0)           // 4 - 2 = 2 < 4
      expect(created.mlInput.Fraud_Score).toBe(10)
      expect(created.fraudScore).toBe(10)
      expect(result.ok && result.claim.fraudScore).toBe(10)

      // Trace dans les logs : montants complets ; les retours d'une autre
      // boutique comptés, jamais identifiés.
      const call = mockLog.info.mock.calls.find(([msg]) => msg === 'claim_ingestion.fraud_adjusted')!
      expect(call[1]).toMatchObject({
        vendorId: 'vendor-1', rawScore: 20, adjustedScore: 10, pastReturns: 4, adjustedPastReturns: 2,
        discount: 2, explainedOwnVendor: 1, explainedOtherVendors: 1,
      })
      expect(JSON.stringify(call[1])).not.toContain('c-other')
    })

    it("retombe sur le score brut si l'explication échoue", async () => {
      mockFraudScore.readCustomerActivity.mockResolvedValue(activity)
      mockFraudScore.computeFraudScore.mockReturnValue(15)
      mockExplain.mockRejectedValue(new Error('db down'))

      const { ingestClaim } = await import('@/lib/services/claim-ingestion')
      const result = await ingestClaim(baseInput)

      expect(result.ok).toBe(true)
      expect(created.fraudScore).toBe(15)
      expect(mockLog.error).toHaveBeenCalledWith('fraud_score.product_issue_explain_error', expect.objectContaining({ origin: 'ingestion', vendorId: 'vendor-1' }))
    })
  })

})
