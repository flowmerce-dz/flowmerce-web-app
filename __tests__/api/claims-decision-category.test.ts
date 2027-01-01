// PATCH /api/claims/[claimId] : le marchand ne peut pas accorder une
// résolution que la règle de la catégorie enregistrée interdit. Une ancienne
// réclamation sans catégorie garde le comportement historique.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mockPrisma = {
  $transaction:       vi.fn((cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  claim:              { findUnique: vi.fn(), updateMany: vi.fn() },
  claimDecisionEvent: { create: vi.fn() },
  returnPolicy:       { findUnique: vi.fn() },
  vendor:             { findUnique: vi.fn() },
}

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: vi.fn().mockResolvedValue(undefined) }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/getSession', () => ({
  getSessionServer: vi.fn().mockResolvedValue({
    user: { id: 'user-1', role: 'VENDOR', email: 'vendeur@example.com' },
  }),
}))

function claimWith(productCategory?: string) {
  return {
    id:             'claim-1',
    vendorId:       'vendor-1',
    status:         'PENDING',
    prediction:     {
      ...(productCategory ? { productCategory } : {}),
      recommendation: { resolution: 'Exchange', score: 0.5, allowed: ['Exchange'] },
    },
    aiDecision:     'Exchange',
    customerName:   'Client Test',
    customerEmail:  'client@example.com',
    customerPhone:  null,
    orderId:        'order-1',
    type:           'REFUND',
    policyRejected: false,
  }
}

const params = Promise.resolve({ claimId: 'claim-1' })

async function decide(body: Record<string, unknown>) {
  const { PATCH } = await import('@/app/api/claims/[claimId]/route')
  return PATCH(new NextRequest('http://localhost:3000/api/claims/claim-1', {
    method:  'PATCH',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify(body),
  }), { params })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.claim.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1', userId: 'user-1' })
  mockPrisma.returnPolicy.findUnique.mockResolvedValue({
    acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
    exchangeOnlyCategories:  ['Shoes'],
    nonRefundableCategories: ['Food'],
  })
})

describe('PATCH /api/claims/[claimId] — règle de la catégorie', () => {
  it('refuse un remboursement pour une catégorie en échange uniquement', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue(claimWith('Shoes'))

    const res = await decide({ status: 'APPROVED', aiDecision: 'Refund' })

    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('RESOLUTION_NOT_ALLOWED')
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
  })

  it('accepte l’échange pour une catégorie en échange uniquement', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue(claimWith('Shoes'))

    const res = await decide({ status: 'APPROVED', aiDecision: 'Exchange' })

    expect(res.status).toBe(200)
  })

  it('ancienne réclamation sans catégorie : remboursement demandé toujours accordable', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue(claimWith())

    const res = await decide({ status: 'APPROVED', aiDecision: 'Refund' })

    expect(res.status).toBe(200)
    expect(mockPrisma.claim.updateMany.mock.calls[0][0].data.aiDecision).toBe('Refund')
  })
})
