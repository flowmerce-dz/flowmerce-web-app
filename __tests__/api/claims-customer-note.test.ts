// Note visible par le client, sur les données réellement écrites par les
// routes : décision (PATCH) puis correction (POST …/amend). Prisma et les
// notifications sont simulés : aucun envoi.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { customerVisibleNote } from '@/lib/claim-customer-note'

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
  getSessionServer: vi.fn().mockResolvedValue({ user: { id: 'user-1', role: 'VENDOR', email: 'vendeur@example.com' } }),
}))

const INTERNAL = 'Client connu pour abus, on revient sur l’échange.'
const pending = {
  id: 'claim-1', vendorId: 'vendor-1', status: 'PENDING', aiDecision: 'Exchange', type: 'EXCHANGE',
  prediction: { recommendation: { resolution: 'Exchange' } }, policyRejected: false,
  customerName: 'Client', customerEmail: 'client@example.com', customerPhone: null, orderId: 'o-1',
}
const params = Promise.resolve({ claimId: 'claim-1' })

function request(method: 'PATCH' | 'POST', path: string, body: Record<string, unknown>) {
  return new NextRequest(`http://localhost:3000${path}`, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}

/** Décision du dashboard (ClaimActions) ; renvoie la réclamation telle qu'écrite. */
async function decide(claim: typeof pending, body: Record<string, unknown>) {
  const { PATCH } = await import('@/app/api/claims/[claimId]/route')
  mockPrisma.claim.findUnique.mockResolvedValueOnce(claim).mockResolvedValueOnce({ id: claim.id })
  const res = await PATCH(request('PATCH', '/api/claims/claim-1', body), { params })
  expect(res.status).toBe(200)
  const data = mockPrisma.claim.updateMany.mock.calls.at(-1)![0].data
  return { ...claim, status: data.status, aiDecision: data.aiDecision ?? claim.aiDecision, prediction: data.prediction }
}

/** Correction par le marchand (AmendDecision) ; renvoie la `prediction` écrite. */
async function amend(claim: typeof pending, aiDecision: string) {
  const { POST } = await import('@/app/api/claims/[claimId]/amend/route')
  mockPrisma.claim.findUnique.mockResolvedValueOnce(claim)
  const res = await POST(request('POST', '/api/claims/claim-1/amend', { aiDecision, reason: INTERNAL }), { params })
  expect(res.status).toBe(200)
  return mockPrisma.claim.updateMany.mock.calls.at(-1)![0].data.prediction
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
  mockPrisma.claim.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.returnPolicy.findUnique.mockResolvedValue(null)
  mockPrisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1' })
})
afterEach(() => { vi.useRealTimers() })

describe('note visible par le client, de bout en bout', () => {
  it('commentaire de décision : visible, sans et avec changement de la recommandation', async () => {
    const same    = await decide(pending, { status: 'APPROVED', aiDecision: 'Exchange', note: 'Échange accordé' })
    const changed = await decide(pending, { status: 'APPROVED', aiDecision: 'Repair',   note: 'Réparation plutôt' })
    expect(changed.prediction.override).toMatchObject({ note: 'Réparation plutôt' })

    expect(customerVisibleNote(same.prediction)).toBe('Échange accordé')
    expect(customerVisibleNote(changed.prediction)).toBe('Réparation plutôt')
  })

  it('correction sans commentaire préalable : le motif interne n’est jamais visible', async () => {
    const decided = await decide(pending, { status: 'APPROVED', aiDecision: 'Exchange' })
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'))
    const prediction = await amend(decided, 'Reject')

    expect(prediction.override.note).toBe(INTERNAL)
    expect(customerVisibleNote(prediction)).toBeNull()
  })

  it('correction après un commentaire : commentaire masqué, motif interne jamais montré', async () => {
    const decided = await decide(pending, { status: 'APPROVED', aiDecision: 'Repair', note: 'Réparation plutôt' })
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'))
    const prediction = await amend(decided, 'Reject')

    expect(prediction.vendorNote).toBe('Réparation plutôt') // toujours en base, pour le marchand
    expect(customerVisibleNote(prediction)).toBeNull()
  })
})
