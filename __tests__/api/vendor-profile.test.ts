// PUT /api/vendors/profile : le marchand modifie sa boutique et ses catégories.
//
// Vendeurs et politiques de retour sont simulés en mémoire pour vérifier ce
// qui est réellement écrit, et sur quel compte.

import { beforeEach, describe, expect, it, vi } from 'vitest'

type VendorRow = {
  id: string; userId: string; status: string; rejectionReason: string | null
  companyName: string; phone: string; address: string; website: string | null
  vendorCategories: string[]
}
type PolicyRow = { vendorId: string; exchangeOnlyCategories: string[]; nonRefundableCategories: string[] }

const db = { vendors: [] as VendorRow[], policies: [] as PolicyRow[] }

function findVendor(where: { id?: string; userId?: string }) {
  return db.vendors.find((v) => (where.id ? v.id === where.id : v.userId === where.userId))
}

const mockPrisma = {
  $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  vendor: {
    findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => findVendor(where) ?? null),
    update: vi.fn(async ({ where, data }: { where: { id?: string; userId?: string }; data: Partial<VendorRow> }) => {
      const v = findVendor(where)
      if (!v) throw new Error('Vendor introuvable')
      Object.assign(v, data)
      return { id: v.id }
    }),
  },
  returnPolicy: {
    findUnique: vi.fn(async ({ where }: { where: { vendorId: string } }) =>
      db.policies.find((p) => p.vendorId === where.vendorId) ?? null),
    update: vi.fn(async ({ where, data }: { where: { vendorId: string }; data: Partial<PolicyRow> }) => {
      const p = db.policies.find((row) => row.vendorId === where.vendorId)!
      Object.assign(p, data)
      return p
    }),
  },
}
const mockSession = vi.fn()

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/getSession', () => ({
  getSessionServer:      () => mockSession(),
  getSessionFromRequest: () => mockSession(),
}))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const BODY = {
  companyName: 'Boutique Lumière', phone: '0555123456', address: 'Alger centre',
  website: 'https://lumiere.dz', categories: ['Clothing', 'Shoes', 'Beauty'],
}

function session(userId: string, role = 'VENDOR') {
  return { user: { id: userId, role, email: `${userId}@example.com` } }
}

function vendorRow(id: string, userId: string, extra: Partial<VendorRow> = {}): VendorRow {
  return {
    id, userId, status: 'APPROVED', rejectionReason: null,
    companyName: `Boutique ${id}`, phone: '0555000000', address: 'Oran', website: null,
    vendorCategories: ['Clothing', 'Shoes', 'Beauty'],
    ...extra,
  }
}

async function put(body: unknown) {
  const { PUT } = await import('@/app/api/vendors/profile/route')
  return PUT(new Request('http://localhost:3000/api/vendors/profile', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  db.vendors = [vendorRow('v-1', 'user-1'), vendorRow('v-2', 'user-2')]
  db.policies = [{
    vendorId: 'v-1',
    exchangeOnlyCategories:  ['Clothing', 'Shoes'],
    nonRefundableCategories: ['Beauty'],
  }]
  mockSession.mockResolvedValue(session('user-1'))
})

describe('accès', () => {
  it('401 sans session, rien n’est écrit', async () => {
    mockSession.mockResolvedValue(null)
    expect((await put(BODY)).status).toBe(401)
    expect(mockPrisma.vendor.update).not.toHaveBeenCalled()
  })

  it.each([
    ['en attente', { status: 'PENDING' }],
    ['documents demandés', { status: 'DOCUMENTS_REQUESTED' }],
    ['suspendu', { status: 'REJECTED', rejectionReason: '[SUSPENDU] impayés' }],
  ])('compte %s : 403', async (_label, extra) => {
    Object.assign(db.vendors[0], extra)
    expect((await put(BODY)).status).toBe(403)
    expect(mockPrisma.vendor.update).not.toHaveBeenCalled()
  })

  it('un admin avec un profil vendeur en attente peut modifier le sien', async () => {
    db.vendors[0].status = 'PENDING'
    mockSession.mockResolvedValue(session('user-1', 'ADMIN'))
    expect((await put(BODY)).status).toBe(200)
  })

  it('404 sans profil vendeur', async () => {
    mockSession.mockResolvedValue(session('user-sans-boutique'))
    expect((await put(BODY)).status).toBe(404)
  })
})

describe('liste blanche', () => {
  it.each([
    ['status', 'APPROVED'],
    ['userId', 'user-2'],
    ['email', 'pirate@example.com'],
    ['vendorId', 'v-2'],
    ['id', 'v-2'],
  ])('refuse le champ %s sans rien écrire', async (key, value) => {
    db.vendors[0].status = 'APPROVED'
    const res = await put({ ...BODY, [key]: value })

    expect(res.status).toBe(400)
    expect((await res.json()).fieldErrors.form).toContain(key)
    expect(mockPrisma.vendor.update).not.toHaveBeenCalled()
  })

  it('un marchand ne modifie jamais le compte d’un autre, quel que soit l’identifiant envoyé', async () => {
    await put({ ...BODY, vendorId: 'v-2' })
    await put({ ...BODY, companyName: 'Modifiée par user-1' })

    expect(db.vendors[0].companyName).toBe('Modifiée par user-1')
    expect(db.vendors[1]).toEqual(vendorRow('v-2', 'user-2'))
    for (const [args] of mockPrisma.vendor.update.mock.calls) {
      expect(args.where).toEqual({ id: 'v-1' })
    }
  })
})

describe('validation', () => {
  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(document.cookie)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://lumiere.dz',
  ])('refuse le site %s', async (website) => {
    const res = await put({ ...BODY, website })
    expect(res.status).toBe(400)
    expect((await res.json()).fieldErrors.website).toBeTruthy()
    expect(mockPrisma.vendor.update).not.toHaveBeenCalled()
  })

  it('site vide : supprimé', async () => {
    db.vendors[0].website = 'https://ancien.dz'
    expect((await put({ ...BODY, website: '' })).status).toBe(200)
    expect(db.vendors[0].website).toBeNull()
  })

  it('mêmes règles que la création de compte, une erreur par champ', async () => {
    const res = await put({ ...BODY, companyName: 'A', phone: '123', address: '' })
    expect(res.status).toBe(400)
    const { fieldErrors } = await res.json()
    expect(Object.keys(fieldErrors).sort()).toEqual(['address', 'companyName', 'phone'])
  })

  it('refuse une liste vide ou une catégorie inconnue', async () => {
    expect((await put({ ...BODY, categories: [] })).status).toBe(400)
    expect((await put({ ...BODY, categories: ['Clothing', 'Weapons'] })).status).toBe(400)
    expect(mockPrisma.vendor.update).not.toHaveBeenCalled()
  })

  it('JSON invalide : 400', async () => {
    expect((await put('{pas du json')).status).toBe(400)
  })

  it('enregistre les champs nettoyés et les catégories sans doublon', async () => {
    const res = await put({ ...BODY, companyName: '  Lumière  ', categories: ['Shoes', 'Shoes', 'Clothing'] })

    expect(res.status).toBe(200)
    expect(db.vendors[0]).toMatchObject({
      companyName: 'Lumière', phone: '0555123456', address: 'Alger centre',
      website: 'https://lumiere.dz', vendorCategories: ['Shoes', 'Clothing'],
      status: 'APPROVED', userId: 'user-1',
    })
    expect((await res.json()).profile.categories).toEqual(['Shoes', 'Clothing'])
  })
})

describe('règles de retour par catégorie', () => {
  it('retirer une catégorie la retire aussi des règles, dans la même transaction', async () => {
    const res = await put({ ...BODY, categories: ['Clothing', 'Beauty'] })

    expect(res.status).toBe(200)
    expect(db.policies[0]).toMatchObject({
      exchangeOnlyCategories:  ['Clothing'],
      nonRefundableCategories: ['Beauty'],
    })
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('passage à une seule catégorie : les deux listes sont vidées', async () => {
    await put({ ...BODY, categories: ['Clothing'] })
    expect(db.policies[0]).toMatchObject({ exchangeOnlyCategories: [], nonRefundableCategories: [] })
  })

  it('sans catégorie retirée, la politique n’est pas réécrite', async () => {
    await put({ ...BODY, categories: ['Beauty', 'Shoes', 'Clothing', 'Books'] })
    expect(mockPrisma.returnPolicy.update).not.toHaveBeenCalled()
  })

  it('sans politique de retour, seules les catégories changent', async () => {
    db.policies = []
    expect((await put({ ...BODY, categories: ['Books'] })).status).toBe(200)
    expect(db.vendors[0].vendorCategories).toEqual(['Books'])
    expect(mockPrisma.returnPolicy.update).not.toHaveBeenCalled()
  })
})

describe('pruneCategoryRules', () => {
  it('ne garde que les catégories encore vendues', async () => {
    const { pruneCategoryRules } = await import('@/lib/services/vendor-profile')
    expect(pruneCategoryRules(
      { exchangeOnlyCategories: ['Shoes', 'Toys'], nonRefundableCategories: ['Food'] },
      ['Shoes', 'Food'],
    )).toEqual({ exchangeOnlyCategories: ['Shoes'], nonRefundableCategories: ['Food'] })
  })

  it('une seule catégorie : listes vides', async () => {
    const { pruneCategoryRules } = await import('@/lib/services/vendor-profile')
    expect(pruneCategoryRules(
      { exchangeOnlyCategories: ['Shoes'], nonRefundableCategories: ['Shoes'] },
      ['Shoes'],
    )).toEqual({ exchangeOnlyCategories: [], nonRefundableCategories: [] })
  })
})
