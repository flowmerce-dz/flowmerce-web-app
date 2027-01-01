// POST /api/return-policy : règles par catégorie enregistrées avec le bouton
// existant. Le serveur refuse une catégorie que le marchand ne vend pas, une
// catégorie dans les deux listes, et « Échange uniquement » sans échange
// accepté. Un appel sans les listes ne les efface jamais.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

type PolicyRow = {
  vendorId:                string
  acceptedTypes:           string[]
  exchangeOnlyCategories:  string[]
  nonRefundableCategories: string[]
  maxClaimDays:            number
}

const vendor = {
  id:               'v_1',
  userId:           'user-1',
  status:           'APPROVED',
  vendorCategories: ['Shoes', 'Clothing', 'Food'] as string[],
}

let stored: PolicyRow | null = null

const mockPrisma = {
  vendor: { findUnique: vi.fn(async () => vendor) },
  returnPolicy: {
    findUnique: vi.fn(async () => stored),
    // Prisma ignore les clés `undefined` : on reproduit ce comportement.
    upsert: vi.fn(async ({ update, create }: { update: Record<string, unknown>; create: PolicyRow }) => {
      const defined = Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined))
      stored = stored ? { ...stored, ...defined } : { ...create, ...defined }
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
  vendor.vendorCategories = ['Shoes', 'Clothing', 'Food']
  stored = {
    vendorId:                'v_1',
    acceptedTypes:           ['EXCHANGE', 'REFUND'],
    exchangeOnlyCategories:  ['Shoes'],
    nonRefundableCategories: ['Food'],
    maxClaimDays:            14,
  }
})

describe('POST /api/return-policy — règles par catégorie', () => {
  it('enregistre les deux listes envoyées', async () => {
    const res = await save({
      acceptedTypes:           ['EXCHANGE', 'REFUND'],
      exchangeOnlyCategories:  ['Clothing'],
      nonRefundableCategories: [],
    })

    expect(res.status).toBe(200)
    expect(stored).toMatchObject({ exchangeOnlyCategories: ['Clothing'], nonRefundableCategories: [] })
  })

  it('refuse une catégorie que le marchand ne vend pas', async () => {
    const res = await save({ exchangeOnlyCategories: ['Books'], nonRefundableCategories: [] })

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe('CATEGORY_NOT_SOLD')
    expect(body.categories).toEqual(['Books'])
    expect(body.error).toContain('« Livres »')
    expect(mockPrisma.returnPolicy.upsert).not.toHaveBeenCalled()
  })

  it('refuse une catégorie présente dans les deux listes', async () => {
    const res = await save({ exchangeOnlyCategories: ['Shoes'], nonRefundableCategories: ['Shoes'] })

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe('CATEGORY_RULE_CONFLICT')
    expect(body.categories).toEqual(['Shoes'])
    expect(mockPrisma.returnPolicy.upsert).not.toHaveBeenCalled()
  })

  it('refuse « Échange uniquement » quand l’échange n’est pas accepté', async () => {
    const res = await save({
      acceptedTypes:           ['REFUND'],
      exchangeOnlyCategories:  ['Shoes'],
      nonRefundableCategories: [],
    })

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe('EXCHANGE_NOT_ACCEPTED')
    expect(body.error).toContain('Échange')
    expect(mockPrisma.returnPolicy.upsert).not.toHaveBeenCalled()
  })

  it('refuse de décocher l’échange alors qu’une catégorie déjà enregistrée est en échange uniquement', async () => {
    // Les listes ne sont pas envoyées : le contrôle porte sur l'état final.
    const res = await save({ acceptedTypes: ['REFUND'] })

    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('EXCHANGE_NOT_ACCEPTED')
  })

  it('accepte « Échange uniquement » quand acceptedTypes est vide (aucune restriction)', async () => {
    const res = await save({ acceptedTypes: [], exchangeOnlyCategories: ['Shoes'], nonRefundableCategories: [] })

    expect(res.status).toBe(200)
  })

  it('un appel sans les listes conserve les règles existantes', async () => {
    const res = await save({ maxClaimDays: 30, acceptedTypes: ['EXCHANGE', 'REFUND'] })

    expect(res.status).toBe(200)
    const update = mockPrisma.returnPolicy.upsert.mock.calls[0][0].update
    expect(update.exchangeOnlyCategories).toBeUndefined()
    expect(update.nonRefundableCategories).toBeUndefined()
    expect(stored).toMatchObject({
      maxClaimDays:            30,
      exchangeOnlyCategories:  ['Shoes'],
      nonRefundableCategories: ['Food'],
    })
  })

  it('refuse des règles quand le marchand vend moins de deux catégories', async () => {
    vendor.vendorCategories = ['Shoes']
    stored = null

    const res = await save({ exchangeOnlyCategories: ['Shoes'], nonRefundableCategories: [] })

    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('CATEGORY_RULES_NEED_TWO_CATEGORIES')
  })

  it('retire les doublons avant d’enregistrer', async () => {
    const res = await save({ exchangeOnlyCategories: ['Clothing', 'Clothing'], nonRefundableCategories: [] })

    expect(res.status).toBe(200)
    expect(stored?.exchangeOnlyCategories).toEqual(['Clothing'])
  })
})
