// Décision et règle par catégorie : la recommandation automatique et les
// résolutions proposées au marchand se limitent aux types autorisés pour la
// catégorie enregistrée. Une ancienne réclamation sans catégorie est inchangée.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { checkVendorDecision, grantableResolutions } from '@/lib/claim-transitions'

const mockPrisma = {
  $transaction:       vi.fn((cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  claimDecisionEvent: { create: vi.fn() },
  claim:              { update: vi.fn(), updateMany: vi.fn() },
  returnPolicy:       { findUnique: vi.fn() },
}

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: vi.fn().mockResolvedValue(undefined) }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const policy = {
  validationMode:          'AI_AUTO' as const,
  maxClaimDays:            30,
  acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
  exchangeOnlyCategories:  ['Shoes'],
  nonRefundableCategories: ['Food'],
}

function claim(productCategory?: string) {
  return {
    id:            'claim-1',
    vendorId:      'vendor-1',
    status:        'PENDING' as const,
    type:          'REFUND' as const,
    orderDate:     new Date(Date.now() - 2 * 86_400_000),
    deliveryDate:  null,
    prediction:    productCategory ? { productCategory } : {},
    customerName:  'Client Test',
    customerEmail: 'client@example.com',
    customerPhone: null,
    orderId:       'order-1',
  }
}

// Le modèle préfère nettement le remboursement.
const refundFirst = {
  resolution: {
    prediction:    'Refund',
    probabilities: { Refund: 0.70, Exchange: 0.20, Repair: 0.10 },
  },
} as never

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.claim.update.mockResolvedValue({})
  mockPrisma.claim.updateMany.mockResolvedValue({ count: 1 })
})

describe('applyMLDecision — catégorie en échange uniquement', () => {
  it('ne recommande jamais un remboursement', async () => {
    const { applyMLDecision } = await import('@/lib/services/claim-decision')
    const r = await applyMLDecision(claim('Shoes'), refundFirst, {
      returnPolicy: policy as never, origin: 'ingestion',
    })

    expect(r.decision).toBe('Exchange')
    const data = mockPrisma.claim.update.mock.calls[0][0].data
    expect(data.prediction.recommendation).toMatchObject({
      resolution: 'Exchange',
      mlTop:      'Refund',
      filtered:   true,
      allowed:    ['Exchange'],
    })
    // Le remboursement n'est pas « éligible » pour cette catégorie.
    expect(data.prediction.refundEligible).toBe(false)
  })

  it('ancienne réclamation sans catégorie : recommandation inchangée', async () => {
    const { applyMLDecision } = await import('@/lib/services/claim-decision')
    const r = await applyMLDecision(claim(), refundFirst, {
      returnPolicy: policy as never, origin: 'ingestion',
    })

    expect(r.decision).toBe('Refund')
    const data = mockPrisma.claim.update.mock.calls[0][0].data
    expect(data.prediction.recommendation).toMatchObject({ resolution: 'Refund', filtered: false })
    expect(data.prediction.refundEligible).toBe(true)
  })

  it('catégorie en règle générale : recommandation inchangée', async () => {
    const { applyMLDecision } = await import('@/lib/services/claim-decision')
    const r = await applyMLDecision(claim('Clothing'), refundFirst, {
      returnPolicy: policy as never, origin: 'ingestion',
    })

    expect(r.decision).toBe('Refund')
  })
})

describe('checkVendorDecision — résolutions limitées par la catégorie', () => {
  const base = {
    from:            'PENDING' as const,
    to:              'APPROVED' as const,
    currentDecision: 'Exchange',
    requestedType:   'REFUND' as const,
    acceptedTypes:   ['EXCHANGE', 'REFUND', 'REPAIR'] as const,
  }

  it('refuse un remboursement pour une catégorie en échange uniquement', () => {
    const err = checkVendorDecision({ ...base, decision: 'Refund', categoryTypes: ['EXCHANGE'] })
    expect(err).toMatchObject({ code: 'RESOLUTION_NOT_ALLOWED', status: 400 })
    expect(err?.message).toContain('Exchange')
  })

  it('accepte l’échange pour une catégorie en échange uniquement', () => {
    expect(checkVendorDecision({ ...base, decision: 'Exchange', categoryTypes: ['EXCHANGE'] })).toBeNull()
  })

  it('le refus reste toujours possible', () => {
    expect(checkVendorDecision({
      ...base, to: 'REJECTED', decision: 'Reject', categoryTypes: ['EXCHANGE'],
    })).toBeNull()
  })

  it('sans catégorie restreinte, la résolution demandée par le client reste accordable', () => {
    expect(checkVendorDecision({
      ...base, acceptedTypes: ['EXCHANGE'], decision: 'Refund', categoryTypes: null,
    })).toBeNull()
  })
})

describe('grantableResolutions', () => {
  it('limitée aux types de la catégorie, sans ajouter la résolution demandée', () => {
    expect(grantableResolutions(['EXCHANGE', 'REFUND'], 'REFUND', ['EXCHANGE'])).toEqual(['Exchange'])
  })

  it('sans restriction de catégorie : comportement historique', () => {
    expect(grantableResolutions(['EXCHANGE'], 'REFUND')).toEqual(['Exchange', 'Refund'])
  })
})
