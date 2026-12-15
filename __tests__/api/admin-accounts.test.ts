// Création de comptes marchands par l'administrateur : accès réservé au rôle
// ADMIN, conversion d'une entrée de la liste d'attente, envoi de l'invitation.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mockPrisma = {
  $transaction:      vi.fn((cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  user:              { findUnique: vi.fn(), create: vi.fn() },
  // Slugs publics déjà pris (lib/services/public-slug) : aucun.
  vendor:            { findMany: vi.fn().mockResolvedValue([]) },
  waitlistEntry:     { updateMany: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
  verificationToken: { deleteMany: vi.fn(), create: vi.fn(), findMany: vi.fn() },
}
const mockSendEmail = vi.fn().mockResolvedValue(undefined)
const mockSession   = vi.fn()
const mockRedirect  = vi.fn((url: string) => { throw new Error(`NEXT_REDIRECT:${url}`) })

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.test' } }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: mockSendEmail,
}))
vi.mock('@/lib/getSession', () => ({
  getSessionServer:      () => mockSession(),
  getSessionFromRequest: () => mockSession(),
}))
vi.mock('next/navigation', () => ({ redirect: mockRedirect }))
vi.mock('@/components/admin/WaitlistManager', () => ({ WaitlistManager: () => null }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const admin  = { user: { id: 'admin-1', role: 'ADMIN',  email: 'admin@example.com' } }
const vendor = { user: { id: 'user-9',  role: 'VENDOR', email: 'vendeur@example.com' } }

const ACCOUNT = {
  name: 'Amina Benali', email: 'amina@example.com', companyName: 'Boutique Lumière',
  phone: '0555123456', address: 'Alger centre',
}

function post(url: string, body?: unknown) {
  return new NextRequest(`http://localhost:3000${url}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function createAccount(body: unknown) {
  const { POST } = await import('@/app/api/admin/accounts/route')
  return POST(post('/api/admin/accounts', body))
}

async function resend(userId: string) {
  const { POST } = await import('@/app/api/admin/accounts/[userId]/invitation/route')
  return POST(post(`/api/admin/accounts/${userId}/invitation`), { params: Promise.resolve({ userId }) })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSession.mockResolvedValue(admin)
  mockPrisma.user.findUnique.mockResolvedValue(null)
  mockPrisma.user.create.mockResolvedValue({ id: 'user-1', email: ACCOUNT.email, name: ACCOUNT.name })
  mockPrisma.waitlistEntry.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.waitlistEntry.findMany.mockResolvedValue([])
  mockPrisma.verificationToken.findMany.mockResolvedValue([])
})

describe('accès admin refusé aux non-admin', () => {
  it('création de compte : 401 sans session', async () => {
    mockSession.mockResolvedValue(null)
    expect((await createAccount(ACCOUNT)).status).toBe(401)
    expect(mockPrisma.user.create).not.toHaveBeenCalled()
  })

  it('création de compte : 403 pour un vendeur', async () => {
    mockSession.mockResolvedValue(vendor)
    expect((await createAccount(ACCOUNT)).status).toBe(403)
    expect(mockPrisma.user.create).not.toHaveBeenCalled()
  })

  it('renvoi d’invitation : 403 pour un vendeur', async () => {
    mockSession.mockResolvedValue(vendor)
    expect((await resend('user-1')).status).toBe(403)
    expect(mockPrisma.verificationToken.create).not.toHaveBeenCalled()
    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('page « Liste d’attente » : un vendeur est redirigé sans lecture des données', async () => {
    mockSession.mockResolvedValue(vendor)
    const { default: Page } = await import('@/app/admin/waitlist/page')

    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/dashboard')
    expect(mockPrisma.waitlistEntry.findMany).not.toHaveBeenCalled()
  })

  it('page « Liste d’attente » : accessible à un admin', async () => {
    const { default: Page } = await import('@/app/admin/waitlist/page')
    await expect(Page()).resolves.toBeTruthy()
    expect(mockPrisma.waitlistEntry.findMany).toHaveBeenCalled()
  })
})

describe('POST /api/admin/accounts', () => {
  it('crée User + Vendor sans mot de passe choisi, convertit l’entrée et envoie l’invitation', async () => {
    const res = await createAccount({ ...ACCOUNT, waitlistEntryId: 'w-1' })

    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ userId: 'user-1', invitationSent: true })

    const created = mockPrisma.user.create.mock.calls[0][0].data
    expect(created).toMatchObject({
      email: ACCOUNT.email, role: 'VENDOR',
      // Les catégories sont choisies par le marchand à l'activation.
      vendor: { create: { companyName: 'Boutique Lumière', status: 'PENDING', vendorCategories: [] } },
    })
    // Lien public du portail de retour, attribué à la création.
    expect(created.vendor.create.publicSlug).toBe('boutique-lumiere')
    // Hash bcrypt d'un secret aléatoire : aucun mot de passe connu de l'admin.
    expect(created.password).toMatch(/^\$2[aby]\$12\$/)

    expect(mockPrisma.waitlistEntry.updateMany).toHaveBeenCalledWith({
      where: { id: 'w-1', convertedAt: null },
      data:  { convertedAt: expect.any(Date), userId: 'user-1' },
    })

    const token = mockPrisma.verificationToken.create.mock.calls[0][0].data
    expect(token.identifier).toBe('invite:user-1')
    expect(token.expires.getTime() - Date.now()).toBeGreaterThan(47 * 3600 * 1000)

    const mail = mockSendEmail.mock.calls[0][0]
    expect(mail.to).toBe(ACCOUNT.email)
    expect(mail.subject).toBe('Votre compte Flowmerce est prêt')
    const link = mail.text.match(/https:\/\/www\.flowmerce-dz\.com\/invite\/(\S+)/)
    expect(link).not.toBeNull()
    // Le jeton stocké est le hash, jamais le jeton envoyé.
    expect(token.token).not.toBe(decodeURIComponent(link![1]))
  })

  it('« Nouveau compte » : crée le compte sans toucher à la liste d’attente', async () => {
    const res = await createAccount(ACCOUNT)

    expect(res.status).toBe(201)
    expect(mockPrisma.waitlistEntry.updateMany).not.toHaveBeenCalled()
    expect(mockSendEmail).toHaveBeenCalledTimes(1)
  })

  it('crée le compte sans catégorie et ignore celles qu’on lui enverrait', async () => {
    const res = await createAccount({ ...ACCOUNT, categories: ['Clothing', 'Shoes'] })

    expect(res.status).toBe(201)
    expect(mockPrisma.user.create.mock.calls[0][0].data.vendor.create.vendorCategories).toEqual([])
  })

  it('refuse un site web qui n’est ni http ni https', async () => {
    const res = await createAccount({ ...ACCOUNT, website: 'javascript:alert(1)' })
    expect(res.status).toBe(400)
    expect(mockPrisma.user.create).not.toHaveBeenCalled()
  })

  it('refuse une entrée déjà convertie', async () => {
    mockPrisma.waitlistEntry.updateMany.mockResolvedValue({ count: 0 })
    mockPrisma.waitlistEntry.findUnique.mockResolvedValue({ id: 'w-1', convertedAt: new Date() })

    const res = await createAccount({ ...ACCOUNT, waitlistEntryId: 'w-1' })
    expect(res.status).toBe(409)
    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('refuse un email déjà utilisé', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'other' })
    const res = await createAccount(ACCOUNT)
    expect(res.status).toBe(409)
    expect(mockPrisma.user.create).not.toHaveBeenCalled()
  })

  it('signale un échec d’envoi sans annuler la création', async () => {
    mockSendEmail.mockRejectedValueOnce(new Error('SMTP down'))
    const res = await createAccount(ACCOUNT)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ userId: 'user-1', invitationSent: false })
  })
})

describe('POST /api/admin/accounts/[userId]/invitation', () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: ACCOUNT.email, name: ACCOUNT.name, role: 'VENDOR' })
  })

  it('renvoie une invitation expirée avec un nouveau jeton', async () => {
    mockPrisma.verificationToken.findMany.mockResolvedValue([
      { identifier: 'invite:user-1', expires: new Date(Date.now() - 1000) },
    ])

    const res = await resend('user-1')

    expect(res.status).toBe(200)
    expect(mockPrisma.verificationToken.deleteMany).toHaveBeenCalledWith({ where: { identifier: 'invite:user-1' } })
    expect(mockPrisma.verificationToken.create).toHaveBeenCalledTimes(1)
    expect(mockSendEmail).toHaveBeenCalledTimes(1)
  })

  it('refuse le renvoi pour un compte déjà activé', async () => {
    mockPrisma.verificationToken.findMany.mockResolvedValue([])
    const res = await resend('user-1')
    expect(res.status).toBe(409)
    expect(mockSendEmail).not.toHaveBeenCalled()
  })
})
