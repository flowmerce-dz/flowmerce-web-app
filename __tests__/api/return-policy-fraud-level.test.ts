// POST /api/return-policy : le seuil envoyé par la page marchand quand on
// choisit un niveau (FRAUD_LEVELS[].threshold) est enregistré tel quel, et ce
// seuil réaffiche le même niveau au rechargement.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { FRAUD_LEVELS, fraudLevelFor } from '@/lib/fraud-levels'

const vendor = { id: 'v_1', userId: 'user-1', status: 'APPROVED', vendorCategories: [] as string[] }

let stored: Record<string, unknown> | null = null

const mockPrisma = {
  vendor: { findUnique: vi.fn(async () => vendor) },
  returnPolicy: {
    findUnique: vi.fn(async () => stored),
    upsert: vi.fn(async ({ update }: { update: Record<string, unknown> }) => {
      stored = { vendorId: vendor.id, ...update }
      return stored
    }),
  },
}

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/getSession', () => ({
  getSessionFromRequest: vi.fn().mockResolvedValue({ user: { id: 'user-1', role: 'VENDOR' } }),
}))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

async function save(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/return-policy/route')
  return POST(new NextRequest('http://localhost:3000/api/return-policy', {
    method:  'POST',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify(body),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  stored = null
})

describe('POST /api/return-policy — niveau de protection', () => {
  it.each([
    ['Strict',    40],
    ['Équilibré', 70],
    ['Flexible',  85],
  ])('« %s » enregistre %i', async (label, expected) => {
    const level = FRAUD_LEVELS.find((l) => l.label === label)!

    const res = await save({ acceptedTypes: ['EXCHANGE', 'REFUND'], fraudScoreThreshold: level.threshold })

    expect(res.status).toBe(200)
    expect(stored?.fraudScoreThreshold).toBe(expected)
    expect(fraudLevelFor(stored!.fraudScoreThreshold as number).label).toBe(label)
  })
})
