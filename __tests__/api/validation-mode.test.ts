// PATCH /api/claims/validation-mode — passage en AI_AUTO.
//
// L'approbation groupée des réclamations en attente exclut celles dont le colis
// a été vérifié avec réserve chez le transporteur (statut autre que VERIFIED,
// ou signalement). Le filtre est appliqué par la base : on vérifie ici qu'il
// est bien transmis. Son effet SQL a été contrôlé sur une base Postgres.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { mockPrisma, mockSession } = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockPrisma: {
    vendor:       { findUnique: vi.fn() },
    returnPolicy: { upsert: vi.fn() },
    claim:        { findMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: mockSession }))
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/services/claim-history', () => ({ recordDecisionEvent: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { ML_ENABLED: 'true' } }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockSession.mockResolvedValue({ user: { id: 'u1', role: 'VENDOR', email: 'v@x.dz' } })
  mockPrisma.vendor.findUnique.mockResolvedValue({ id: 'v1' })
  mockPrisma.returnPolicy.upsert.mockResolvedValue({})
  mockPrisma.claim.findMany.mockResolvedValue([])
})

async function patch(validationMode: string) {
  const { PATCH } = await import('@/app/api/claims/validation-mode/route')
  return PATCH(new NextRequest('http://localhost:3000/api/claims/validation-mode', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ validationMode }),
  }))
}

describe('PATCH /api/claims/validation-mode', () => {
  it('AI_AUTO : seules les réclamations sans colis ou au colis vérifié sans réserve sont candidates', async () => {
    const res = await patch('AI_AUTO')
    expect(res.status).toBe(200)

    const where = mockPrisma.claim.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      vendorId:   'v1',
      status:     'PENDING',
      type:       { not: 'REFUND' },
      aiDecision: { in: ['Exchange', 'Repair'] },
    })
    expect(where.AND).toContainEqual({
      OR: [
        { shipment: { is: null } },
        { shipment: { is: { verificationStatus: 'VERIFIED', flags: { isEmpty: true } } } },
      ],
    })
  })

  it('AI_AUTO : une réclamation au téléphone non vérifié n\'est jamais candidate (null et true le restent)', async () => {
    await patch('AI_AUTO')

    const where = mockPrisma.claim.findMany.mock.calls[0][0].where
    // null (canal par clé API) et true restent candidats ; false est exclu.
    // Jamais `not: false`, qui exclurait aussi les NULL en SQL.
    expect(where.AND).toContainEqual({
      OR: [{ customerPhoneVerified: null }, { customerPhoneVerified: true }],
    })
  })

  it('MANUAL : aucune approbation, aucune lecture des réclamations', async () => {
    const res = await patch('MANUAL')
    expect(await res.json()).toEqual({ validationMode: 'MANUAL', approved: 0 })
    expect(mockPrisma.claim.findMany).not.toHaveBeenCalled()
  })
})
