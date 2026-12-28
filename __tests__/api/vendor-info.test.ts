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
const { mockBuildForm, mockPhoneRequired } = vi.hoisted(() => ({ mockBuildForm: vi.fn(), mockPhoneRequired: vi.fn() }))
vi.mock('@/lib/services/return-form-builder', () => ({ buildReturnForm: mockBuildForm }))
vi.mock('@/lib/delivery/customer-phone', () => ({ customerPhoneRequired: mockPhoneRequired }))
const { mockCarrierChoices } = vi.hoisted(() => ({ mockCarrierChoices: vi.fn() }))
vi.mock('@/lib/delivery/carrier-choice', () => ({ hostedCarrierChoices: mockCarrierChoices }))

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
      partnerAppId: null as string | null,
      partnerApp: null as { status: string } | null,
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
  mockBuildForm.mockReturnValue({ sections: [] })
  mockPhoneRequired.mockResolvedValue(false)
  mockCarrierChoices.mockResolvedValue([])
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

describe('GET /api/return/[token]/vendor-info — téléphone exigé par le transporteur', () => {
  it('marchand connecté à Yalidine : formulaire construit avec le téléphone obligatoire', async () => {
    mockFindUnique.mockResolvedValue(session())
    mockPhoneRequired.mockResolvedValue(true)
    const res = await callGet()
    expect(res.status).toBe(200)
    expect(mockPhoneRequired).toHaveBeenCalledWith('v_1')
    expect(mockBuildForm).toHaveBeenCalledWith(expect.anything(), null, { customerPhoneRequired: true })
  })

  it('aucun transporteur ne l’exige : téléphone facultatif', async () => {
    mockFindUnique.mockResolvedValue(session())
    await callGet()
    expect(mockBuildForm).toHaveBeenCalledWith(expect.anything(), null, { customerPhoneRequired: false })
  })

  it('règle illisible (base en panne) : formulaire servi quand même, téléphone facultatif', async () => {
    mockFindUnique.mockResolvedValue(session())
    mockPhoneRequired.mockRejectedValue(new Error('db down'))
    const res = await callGet()
    expect(res.status).toBe(200)
    expect(mockBuildForm).toHaveBeenCalledWith(expect.anything(), null, { customerPhoneRequired: false })
  })
})

// Session ouverte par le portail de retour sans compte (`/r/<slug>`) : aucune
// clé API, marchand lié directement. Le client saisit son nom sur le
// formulaire : il n'est jamais pré-rempli depuis le transporteur.
describe('GET /api/return/[token]/vendor-info — session du portail sans compte', () => {
  const merchant = { id: 'v_1', status: 'APPROVED', companyName: 'Caba Store', returnPolicy: null }
  const portal = (over: Record<string, unknown> = {}) => session({
    vendor: null, vendorId: null, merchant, merchantId: 'v_1', customerName: '',
    customerPhone: '0770000000', trackingNumber: 'yal-ORIG01', deliveryProvider: 'YALIDINE',
    customerPhoneVerified: false, ...over,
  })

  it('renvoie le formulaire du marchand, nom du client à saisir, produit et email pré-remplis', async () => {
    mockFindUnique.mockResolvedValue(portal())
    const res  = await callGet()
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ valid: true, companyName: 'Caba Store' })
    expect(body.prefill).toMatchObject({ order_id: 'CMD-1', product_name: 'Nike Air Max', customer_email: 'a***@exemple.com' })
    expect(body.prefill).not.toHaveProperty('customer_name')
    expect(mockPhoneRequired).toHaveBeenCalledWith('v_1')
    expect(mockBuildForm).toHaveBeenCalledWith(merchant, null, { customerPhoneRequired: false })
  })

  it('marchand bloqué → 403', async () => {
    mockFindUnique.mockResolvedValue(portal({ merchant: { ...merchant, status: 'PENDING' } }))
    const res = await callGet()
    expect(res.status).toBe(403)
    expect((await res.json()).valid).toBe(false)
  })
})

// « Société de livraison » : à part, hors de la définition du formulaire.
describe('GET /api/return/[token]/vendor-info — société de livraison', () => {
  const TWO = [{ value: 'YALIDINE', label: 'Yalidine' }, { value: 'ECOTRACK', label: 'DHD' }]

  it('au moins deux transporteurs : liste renvoyée à part, formulaire inchangé', async () => {
    mockFindUnique.mockResolvedValue(session())
    mockCarrierChoices.mockResolvedValue(TWO)
    const body = await (await callGet()).json()
    expect(mockCarrierChoices).toHaveBeenCalledWith('v_1')
    expect(body.deliveryCarriers).toEqual(TWO)
    expect(body.form).toEqual({ sections: [] })
    expect(JSON.stringify(body.form)).not.toContain('carrier')
  })

  it.each([
    ['aucun', []],
    ['un seul', [{ value: 'MDM', label: 'MDM Express' }]],
  ])('%s transporteur : pas de liste', async (_l, choices) => {
    mockFindUnique.mockResolvedValue(session())
    mockCarrierChoices.mockResolvedValue(choices)
    const body = await (await callGet()).json()
    expect(body).not.toHaveProperty('deliveryCarriers')
  })

  it('session ouverte par le portail : pas de liste (colis déjà identifié), base non lue', async () => {
    mockFindUnique.mockResolvedValue(session({ deliveryProvider: 'YALIDINE', trackingNumber: 'yal-ORIG01' }))
    mockCarrierChoices.mockResolvedValue(TWO)
    const body = await (await callGet()).json()
    expect(body).not.toHaveProperty('deliveryCarriers')
    expect(mockCarrierChoices).not.toHaveBeenCalled()
  })

  it('base en panne : formulaire servi, sans liste', async () => {
    mockFindUnique.mockResolvedValue(session())
    mockCarrierChoices.mockRejectedValue(new Error('db down'))
    const res = await callGet()
    expect(res.status).toBe(200)
    expect(await res.json()).not.toHaveProperty('deliveryCarriers')
  })
})

describe('GET /api/return/[token]/vendor-info — plateforme partenaire', () => {
  const approved = { status: 'APPROVED', companyName: 'Caba Store', returnPolicy: null }
  const partnerSession = (status: string) =>
    session({ vendor: { isActive: true, partnerAppId: 'app-1', partnerApp: { status }, vendorId: 'v_1', vendor: approved } })

  it('suspendue : 403, ni formulaire ni données de commande', async () => {
    mockFindUnique.mockResolvedValue(partnerSession('SUSPENDED'))
    const res  = await callGet()
    const body = await res.json()
    expect(res.status).toBe(403)
    expect(body.valid).toBe(false)
    expect(body.form).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('Ahmed')
  })

  it('approuvée : formulaire servi', async () => {
    mockFindUnique.mockResolvedValue(partnerSession('APPROVED'))
    expect((await callGet()).status).toBe(200)
  })

  it('session du portail, sans clé API : non concernée', async () => {
    mockFindUnique.mockResolvedValue(session({ vendor: null, merchant: { id: 'v_1', ...approved } }))
    expect((await callGet()).status).toBe(200)
  })
})
