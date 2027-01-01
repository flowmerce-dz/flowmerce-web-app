// Décision sur une réclamation dont le marchand a corrigé la catégorie : les
// règles par catégorie s'appliquent à la catégorie corrigée, côté serveur, et
// l'e-mail de décision reçoit la mention « déclarée : X, corrigée : Y ».
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mockPrisma = {
  $transaction:       vi.fn((cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  claim:              { findUnique: vi.fn(), updateMany: vi.fn() },
  claimDecisionEvent: { create: vi.fn() },
  returnPolicy:       { findUnique: vi.fn() },
  vendor:             { findUnique: vi.fn() },
}
const mockNotify = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: mockNotify }))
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

function correctedClaim(corrected: string, aiDecision: string | null) {
  return {
    id: 'claim-1', vendorId: 'vendor-1', status: 'PENDING', policyRejected: false,
    prediction: {
      productCategory:    corrected,
      categoryCorrection: { declared: 'Clothing', corrected, correctedAt: '2026-12-15T10:00:00Z', correctedBy: 'v' },
    },
    aiDecision, customerName: 'Client Test', customerEmail: 'client@example.com', customerPhone: null,
    orderId: 'order-1', type: 'REFUND',
  }
}

async function decide(body: Record<string, unknown>) {
  const { PATCH } = await import('@/app/api/claims/[claimId]/route')
  const res = await PATCH(new NextRequest('http://localhost:3000/api/claims/claim-1', {
    method:  'PATCH',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify(body),
  }), { params: Promise.resolve({ claimId: 'claim-1' }) })
  return { status: res.status, json: await res.json() }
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

describe('décision après correction vers « Aucun retour »', () => {
  it('le serveur refuse toute acceptation choisie', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue(correctedClaim('Food', null))

    for (const aiDecision of ['Exchange', 'Refund', 'Repair']) {
      const { status, json } = await decide({ status: 'APPROVED', aiDecision })
      expect(status).toBe(400)
      expect(json.code).toBe('RESOLUTION_NOT_ALLOWED')
      expect(json.error).toContain('seul le refus')
    }
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
  })

  it('le serveur refuse aussi l’acceptation de la décision déjà portée par la réclamation', async () => {
    // Recommandation posée avant la correction, sans résolution choisie.
    mockPrisma.claim.findUnique.mockResolvedValue(correctedClaim('Food', 'Exchange'))

    const { status, json } = await decide({ status: 'APPROVED' })

    expect(status).toBe(400)
    expect(json.code).toBe('RESOLUTION_NOT_ALLOWED')
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
  })

  it('le refus reste possible et l’e-mail porte la mention de correction', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue(correctedClaim('Food', null))

    const { status } = await decide({ status: 'REJECTED', aiDecision: 'Reject' })

    expect(status).toBe(200)
    expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({
      status:             'REJECTED',
      categoryCorrection: { declared: 'Clothing', corrected: 'Food' },
    }))
  })
})

describe('décision après correction vers « Échange uniquement »', () => {
  it('seul l’échange peut être accordé', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue(correctedClaim('Shoes', 'Exchange'))

    const refused = await decide({ status: 'APPROVED', aiDecision: 'Refund' })
    expect(refused.status).toBe(400)
    expect(refused.json.code).toBe('RESOLUTION_NOT_ALLOWED')

    const accepted = await decide({ status: 'APPROVED', aiDecision: 'Exchange' })
    expect(accepted.status).toBe(200)
    expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({
      status:             'APPROVED',
      aiDecision:         'Exchange',
      categoryCorrection: { declared: 'Clothing', corrected: 'Shoes' },
    }))
  })
})

describe('sans correction', () => {
  it('aucune mention dans la notification', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue({
      ...correctedClaim('Clothing', 'Refund'),
      prediction: { productCategory: 'Clothing' },
    })

    const { status } = await decide({ status: 'APPROVED', aiDecision: 'Refund' })

    expect(status).toBe(200)
    expect(mockNotify.mock.calls[0][0].categoryCorrection).toBeNull()
  })

  it('passage en cours d’examen : aucune mention, ce n’est pas une décision', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue(correctedClaim('Shoes', 'Exchange'))

    await decide({ status: 'IN_PROGRESS' })

    expect(mockNotify.mock.calls[0][0].categoryCorrection).toBeNull()
  })
})
