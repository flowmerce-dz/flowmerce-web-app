// PATCH /api/claims/[claimId]/category : le marchand corrige la catégorie
// produit d'une réclamation en attente, parmi ses catégories. La trace (catégorie
// déclarée, catégorie corrigée) vit dans le JSON `prediction`, et la
// recommandation est recalculée depuis la sortie déjà stockée du modèle.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

type ClaimRow = {
  id: string; vendorId: string; status: string; policyRejected: boolean
  prediction: Record<string, unknown> | null
  aiDecision: string | null; aiScore: number | null; type: string | null
  orderDate: Date | null; resolutionSource: string | null
}

let claim: ClaimRow
const vendors: Record<string, { id: string; userId: string; vendorCategories: string[] }> = {}

const mockPrisma = {
  claim: {
    findUnique: vi.fn(async () => claim),
    updateMany: vi.fn(async ({ where, data }: { where: Partial<ClaimRow>; data: Partial<ClaimRow> }) => {
      const matches = Object.entries(where).every(([k, v]) => claim[k as keyof ClaimRow] === v)
      if (!matches) return { count: 0 }
      Object.assign(claim, data)
      return { count: 1 }
    }),
  },
  vendor: {
    findUnique: vi.fn(async ({ where }: { where: { userId?: string; id?: string } }) =>
      Object.values(vendors).find((v) => (where.userId ? v.userId === where.userId : v.id === where.id)) ?? null),
  },
  returnPolicy: {
    findUnique: vi.fn(async () => ({
      maxClaimDays:            30,
      acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
      exchangeOnlyCategories:  ['Shoes'],
      nonRefundableCategories: ['Food'],
    })),
  },
}

const mockSession = vi.fn()
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: () => mockSession() }))
// Aucune notification à la correction : le client l'apprend avec la décision.
const mockNotify = vi.fn()
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: mockNotify }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

// Sortie du modèle stockée à l'ingestion : il préfère le remboursement.
const ML_OUTPUT = {
  resolution: {
    prediction:    'Refund',
    probabilities: { Refund: 0.6, Exchange: 0.3, Repair: 0.1 },
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  vendors.v1 = { id: 'vendor-1', userId: 'user-1', vendorCategories: ['Shoes', 'Clothing', 'Food'] }
  vendors.v2 = { id: 'vendor-2', userId: 'user-2', vendorCategories: ['Shoes', 'Clothing'] }
  mockSession.mockResolvedValue({ user: { id: 'user-1', role: 'VENDOR', email: 'vendeur@example.com' } })
  claim = {
    id: 'claim-1', vendorId: 'vendor-1', status: 'PENDING', policyRejected: false,
    prediction: { productCategory: 'Clothing', ...ML_OUTPUT, recommendation: { resolution: 'Refund' } },
    aiDecision: 'Refund', aiScore: 0.6, type: 'REFUND',
    orderDate: new Date(Date.now() - 2 * 86_400_000), resolutionSource: 'MODEL',
  }
})

async function correct(body: unknown) {
  const { PATCH } = await import('@/app/api/claims/[claimId]/category/route')
  const res = await PATCH(new NextRequest('http://localhost:3000/api/claims/claim-1/category', {
    method:  'PATCH',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify(body),
  }), { params: Promise.resolve({ claimId: 'claim-1' }) })
  return { status: res.status, json: await res.json() }
}

describe('PATCH /api/claims/[claimId]/category', () => {
  it('corrige la catégorie et garde la trace dans prediction', async () => {
    const { status, json } = await correct({ category: 'Shoes' })

    expect(status).toBe(200)
    expect(json.claim.categoryCorrection).toEqual({ declared: 'Clothing', corrected: 'Shoes' })
    expect(mockNotify).not.toHaveBeenCalled()
    expect(claim.prediction).toMatchObject({
      productCategory:    'Shoes',
      categoryCorrection: { declared: 'Clothing', corrected: 'Shoes', correctedBy: 'vendeur@example.com' },
    })
  })

  it('« Échange uniquement » : la recommandation affichée devient l’échange, sans rappeler le modèle', async () => {
    await correct({ category: 'Shoes' })

    expect(claim.aiDecision).toBe('Exchange')
    expect(claim.aiScore).toBe(0.3)
    expect(claim.prediction).toMatchObject({
      recommendation: { resolution: 'Exchange', mlTop: 'Refund', filtered: true, allowed: ['Exchange'] },
      refundEligible: false,
    })
  })

  it('« Aucun retour » : plus de recommandation, et la réclamation n’est pas refusée d’office', async () => {
    await correct({ category: 'Food' })

    expect(claim.aiDecision).toBeNull()
    expect(claim.resolutionSource).toBeNull()
    expect(claim.status).toBe('PENDING')
    expect(claim.policyRejected).toBe(false)
    expect(claim.prediction).toMatchObject({ recommendation: { reason: 'NO_ALLOWED_RESOLUTION' } })
  })

  it('conserve la catégorie déclarée par le client après deux corrections', async () => {
    await correct({ category: 'Shoes' })
    const second = await correct({ category: 'Food' })

    expect(second.status).toBe(200)
    expect(claim.prediction).toMatchObject({
      productCategory:    'Food',
      categoryCorrection: { declared: 'Clothing', corrected: 'Food' },
    })
  })

  it('refusée après décision', async () => {
    claim.status = 'APPROVED'

    const { status, json } = await correct({ category: 'Shoes' })

    expect(status).toBe(409)
    expect(json.code).toBe('CLAIM_NOT_PENDING')
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
  })

  it('refusée sur une réclamation refusée d’office par la politique', async () => {
    claim.policyRejected = true
    claim.status = 'REJECTED'

    const { status, json } = await correct({ category: 'Shoes' })

    expect(status).toBe(409)
    expect(json.code).toBe('CLAIM_POLICY_REJECTED')
  })

  it('refusée sur une catégorie que le marchand ne vend pas', async () => {
    const { status, json } = await correct({ category: 'Books' })

    expect(status).toBe(400)
    expect(json.code).toBe('CATEGORY_NOT_SOLD')
    expect(json.error).toContain('« Livres »')
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
  })

  it('refusée sur une catégorie inconnue', async () => {
    const { status, json } = await correct({ category: 'Gadgets' })

    expect(status).toBe(400)
    expect(json.code).toBe('CATEGORY_UNKNOWN')
  })

  it('refuse tout champ inconnu', async () => {
    const { status, json } = await correct({ category: 'Shoes', aiDecision: 'Refund' })

    expect(status).toBe(400)
    expect(json.code).toBe('INVALID_BODY')
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
  })

  it('refuse la même catégorie', async () => {
    const { status, json } = await correct({ category: 'Clothing' })

    expect(status).toBe(400)
    expect(json.code).toBe('CATEGORY_UNCHANGED')
  })

  it('refuse la réclamation d’un autre marchand', async () => {
    mockSession.mockResolvedValue({ user: { id: 'user-2', role: 'VENDOR', email: 'autre@example.com' } })

    const { status } = await correct({ category: 'Shoes' })

    expect(status).toBe(403)
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
  })

  it('refuse une requête sans session', async () => {
    mockSession.mockResolvedValue(null)

    const { status } = await correct({ category: 'Shoes' })

    expect(status).toBe(401)
  })

  it('refusée si le marchand vend moins de deux catégories', async () => {
    vendors.v1.vendorCategories = ['Clothing']

    const { status, json } = await correct({ category: 'Shoes' })

    expect(status).toBe(400)
    expect(json.code).toBe('CATEGORY_CORRECTION_UNAVAILABLE')
  })

  it('une décision prise entre-temps l’emporte (409)', async () => {
    mockPrisma.claim.updateMany.mockResolvedValueOnce({ count: 0 })

    const { status, json } = await correct({ category: 'Shoes' })

    expect(status).toBe(409)
    expect(json.code).toBe('CONCURRENT_UPDATE')
  })
})
