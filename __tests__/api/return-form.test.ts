import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mockValidateApiKey = vi.fn()
const { mockPhoneRequired } = vi.hoisted(() => ({ mockPhoneRequired: vi.fn() }))

vi.mock('@/lib/delivery/customer-phone', () => ({ customerPhoneRequired: mockPhoneRequired }))

vi.mock('@/lib/api-key-auth', () => ({
  validateApiKey: (...args: unknown[]) => mockValidateApiKey(...args),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    apiKey: {
      update: vi.fn().mockResolvedValue({}),
    },
  },
}))

vi.mock('@/lib/logger', () => ({
  log: {
    info:  vi.fn(),
    error: vi.fn(),
  },
}))

const vendor = {
  id:          'v_1',
  companyName: 'Caba Store',
  website:     'https://caba.example.com',
  status:      'APPROVED',
  returnPolicy: null,
}

const keyRecord = {
  id:     'k_1',
  key:    'hash',
  vendor,
}

function authOk() {
  mockValidateApiKey.mockResolvedValue({ ok: true, keyRecord })
}

function authFail() {
  mockValidateApiKey.mockResolvedValue({
    ok:       false,
    response: NextResponse.json({ error: 'Clé API invalide ou révoquée' }, { status: 401 }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPhoneRequired.mockResolvedValue(false)
})

const phoneField = (body: { sections: { fields: { id: string; required: boolean }[] }[] }) =>
  body.sections.flatMap((s) => s.fields).find((f) => f.id === 'customer_phone')

async function callGet(headers: Record<string, string>) {
  const { GET } = await import('@/app/api/v1/return-form/route')
  const req = new NextRequest('http://localhost:3000/api/v1/return-form', { headers })
  return GET(req)
}

describe('GET /api/v1/return-form', () => {
  it('rejette une clé API invalide avec 401', async () => {
    authFail()

    const res = await callGet({ authorization: 'Bearer cle-invalide' })

    expect(res.status).toBe(401)
    expect(mockValidateApiKey).toHaveBeenCalledWith('cle-invalide')
  })

  it('retourne le formulaire générique pour le vendeur de la clé', async () => {
    authOk()

    const res = await callGet({ authorization: 'Bearer cle-valide' })

    expect(res.status).toBe(200)
    const body = await res.json()

    // v3 depuis l'ajout de `product_category` (v2 : section `consent`), mais
    // toujours rendable par un moteur v1 — c'est ce que dit `min_compatible_version`.
    expect(body.version).toBe(3)
    expect(body.min_compatible_version).toBe(1)
    expect(body.title).toBe('Demande de retour')
    expect(body.meta.shop).toEqual({ name: 'Caba Store', slug: 'caba-store', website: 'https://caba.example.com' })
    expect(body.sections.map((s: { id: string }) => s.id)).toEqual([
      'order', 'reason', 'resolution', 'description', 'consent',
    ])
    expect(body.sections[1].fields[0].id).toBe('reason')
  })

  it('gère aussi la clé via l’en-tête x-api-key', async () => {
    authOk()

    const res = await callGet({ 'x-api-key': 'cle-x' })

    expect(res.status).toBe(200)
    expect(mockValidateApiKey).toHaveBeenCalledWith('cle-x')
  })

  it('met à jour lastUsedAt de la clé et journalise', async () => {
    authOk()

    const prisma = (await import('@/lib/prisma')).prisma
    const logger = (await import('@/lib/logger')).log

    await callGet({ authorization: 'Bearer cle-valide' })

    expect(prisma.apiKey.update).toHaveBeenCalledWith({
      where: { id: 'k_1' },
      data:  { lastUsedAt: expect.any(Date) },
    })
    expect(logger.info).toHaveBeenCalledWith('return_form_fetched', { vendorId: 'v_1' })
  })

  it('téléphone facultatif par défaut (aucun transporteur ne l’exige)', async () => {
    authOk()
    const res = await callGet({ authorization: 'Bearer cle-valide' })
    expect(phoneField(await res.json())?.required).toBe(false)
    expect(mockPhoneRequired).toHaveBeenCalledWith('v_1')
  })

  it('téléphone obligatoire quand le transporteur du marchand l’exige (Yalidine)', async () => {
    authOk()
    mockPhoneRequired.mockResolvedValue(true)
    const res = await callGet({ authorization: 'Bearer cle-valide' })
    expect(phoneField(await res.json())?.required).toBe(true)
  })

  it('règle illisible (base en panne) : formulaire servi, téléphone facultatif', async () => {
    authOk()
    mockPhoneRequired.mockRejectedValue(new Error('db down'))
    const res = await callGet({ authorization: 'Bearer cle-valide' })
    expect(res.status).toBe(200)
    expect(phoneField(await res.json())?.required).toBe(false)
  })
})

// La recherche chez plusieurs transporteurs ne change pas le contrat servi aux
// plugins des boutiques : seul le caractère obligatoire du téléphone dépend des
// transporteurs du marchand, et la « Société de livraison » n'y figure pas.
describe('GET /api/v1/return-form — contrat inchangé', () => {
  it('définition identique, hors téléphone devenu obligatoire', async () => {
    authOk()
    const optional = await (await callGet({ authorization: 'Bearer cle-valide' })).json()
    mockPhoneRequired.mockResolvedValue(true)
    const required = await (await callGet({ authorization: 'Bearer cle-valide' })).json()

    expect(phoneField(optional)?.required).toBe(false)
    expect(phoneField(required)?.required).toBe(true)
    phoneField(required)!.required = false
    expect(required).toEqual(optional)
  })

  it('aucun champ ni propriété « société de livraison »', async () => {
    authOk()
    mockPhoneRequired.mockResolvedValue(true)
    const body = await (await callGet({ authorization: 'Bearer cle-valide' })).json()
    expect(Object.keys(body).sort()).toEqual(['description', 'merchant_fields', 'meta', 'min_compatible_version', 'sections', 'title', 'version'])
    expect(JSON.stringify(body)).not.toMatch(/carrier|soci[ée]t[ée] de livraison/i)
    expect(body.version).toBe(3)
  })
})

