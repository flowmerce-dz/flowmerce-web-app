// __tests__/api/vendor-info.test.ts — Flowmerce
//
// GET /api/return/[token]/vendor-info : une session déjà utilisée ne renvoie
// plus le formulaire. Le client voit que sa demande est déjà envoyée, au lieu
// de remplir le formulaire pour se heurter au refus du dépôt (409).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mockFindUnique = vi.fn()

vi.mock('@/lib/prisma', () => ({
  prisma: { returnSession: { findUnique: (...args: unknown[]) => mockFindUnique(...args) } },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn().mockResolvedValue(true) }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/services/return-form-builder', () => ({ buildReturnForm: () => ({ sections: [] }) }))

const DAY = 86_400_000

function session(overrides: Record<string, unknown> = {}) {
  return {
    id:            'rs_1',
    token:         'ret_abc',
    orderId:       'CMD-1',
    customerName:  'Ahmed Benali',
    customerEmail: 'ahmed@exemple.com',
    customerPhone: '0550123456',
    productName:   'Nike Air Max',
    orderDate:     '2026-11-01',
    shopName:      'Caba Store',
    expiresAt:     new Date(Date.now() + DAY),
    usedAt:        null,
    vendor: {
      isActive: true,
      vendorId: 'v_1',
      vendor:   { status: 'APPROVED', companyName: 'Caba Store', returnPolicy: null },
    },
    ...overrides,
  }
}

async function callGet() {
  const { GET } = await import('@/app/api/return/[token]/vendor-info/route')
  const req = new NextRequest('http://localhost:3000/api/return/ret_abc/vendor-info')
  return GET(req, { params: Promise.resolve({ token: 'ret_abc' }) })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('GET /api/return/[token]/vendor-info — session déjà utilisée', () => {
  it('ne renvoie ni formulaire ni données de commande, et le dit au client', async () => {
    mockFindUnique.mockResolvedValue(session({ usedAt: new Date(Date.now() - 1000) }))

    const res  = await callGet()
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.valid).toBe(false)
    expect(body.alreadySubmitted).toBe(true)
    // Texte neutre : la demande a pu être refusée d'office, elle n'est alors pas « en cours de traitement ».
    expect(body.error).toBe('Votre demande de retour a déjà été envoyée. La réponse vous est envoyée par e-mail.')
    expect(body.form).toBeUndefined()
    expect(body.prefill).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('Ahmed')
  })

  it('le signale même si le lien a expiré depuis', async () => {
    mockFindUnique.mockResolvedValue(session({ usedAt: new Date(Date.now() - 3 * DAY), expiresAt: new Date(Date.now() - DAY) }))

    const body = await (await callGet()).json()

    expect(body.alreadySubmitted).toBe(true)
  })

  it('sert toujours le formulaire pour une session non utilisée', async () => {
    mockFindUnique.mockResolvedValue(session())

    const res  = await callGet()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.valid).toBe(true)
    expect(body.alreadySubmitted).toBeUndefined()
    expect(body.form).toEqual({ sections: [] })
  })
})
