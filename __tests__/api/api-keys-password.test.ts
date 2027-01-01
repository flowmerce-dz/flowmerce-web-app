// Clés API manuelles (design §8) : un compte sans mot de passe ne les gère
// pas ; les clés posées par une plateforme partenaire restent à part.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { mockPrisma, mockSession } = vi.hoisted(() => ({
  mockPrisma: {
    user:   { findUnique: vi.fn() },
    vendor: { findUnique: vi.fn() },
    apiKey: {
      findMany:  vi.fn(),
      count:     vi.fn(),
      findFirst: vi.fn(),
      create:    vi.fn(),
      update:    vi.fn(),
    },
  },
  mockSession: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/getSession', () => ({ getSessionFromRequest: () => mockSession() }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { GET, POST } from '@/app/api/api-keys/route'
import { DELETE } from '@/app/api/api-keys/[keyId]/route'

const vendorSession = { user: { id: 'user-1', role: 'VENDOR', email: 'vendeur@example.com', authMethod: 'password' } }
const partnerSession = {
  user: { ...vendorSession.user, authMethod: 'partner', partnerAppId: 'app-1', partnerLinkId: 'link-1' },
}

const PASSWORD_LOGIN_REQUIRED = {
  error: 'Connectez-vous avec votre mot de passe pour gérer vos clés API.',
  code: 'password_login_required',
}

const PASSWORD_REQUIRED = {
  error: 'Définissez un mot de passe pour gérer vos clés API.',
  code: 'password_required',
}

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost:3000/api/api-keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
const get = () => new NextRequest('http://localhost:3000/api/api-keys')
const del = () => new NextRequest('http://localhost:3000/api/api-keys/key-1', { method: 'DELETE' })
const params = Promise.resolve({ keyId: 'key-1' })

beforeEach(() => {
  vi.clearAllMocks()
  mockSession.mockResolvedValue(vendorSession)
  mockPrisma.user.findUnique.mockResolvedValue({ password: '$2a$12$hash' })
  mockPrisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1', status: 'APPROVED' })
  mockPrisma.apiKey.findMany.mockResolvedValue([])
  mockPrisma.apiKey.count.mockResolvedValue(0)
  mockPrisma.apiKey.findFirst.mockResolvedValue(null)
  mockPrisma.apiKey.create.mockResolvedValue({
    id: 'key-1', name: 'Production', keyPrefix: 'flk_abcd',
    isActive: true, lastUsedAt: null, createdAt: new Date('2026-11-29T00:00:00Z'),
  })
  mockPrisma.apiKey.update.mockResolvedValue({})
})

describe('GET /api/api-keys', () => {
  it('ne liste que les clés manuelles et signale qu’elles sont gérables', async () => {
    const res = await GET(get())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ keys: [], canManageKeys: true, hasPassword: true })
    expect(mockPrisma.apiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { vendorId: 'vendor-1', isActive: true, partnerAppId: null },
      }),
    )
  })

  it('renvoie canManageKeys: false pour un compte sans mot de passe, lu en base', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ password: null })
    const res = await GET(get())
    expect(res.status).toBe(200)
    expect((await res.json()).canManageKeys).toBe(false)
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { password: true },
    })
  })
})

describe('GET /api/api-keys — session partenaire', () => {
  it('canManageKeys: false même avec un mot de passe (session détenue peut-être par la plateforme)', async () => {
    mockSession.mockResolvedValue(partnerSession)
    const res = await GET(get())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ keys: [], canManageKeys: false, hasPassword: true })
  })

  it('compte sans mot de passe : hasPassword: false (la page invite à en définir un)', async () => {
    mockSession.mockResolvedValue(partnerSession)
    mockPrisma.user.findUnique.mockResolvedValue({ password: null })
    expect(await (await GET(get())).json()).toMatchObject({ canManageKeys: false, hasPassword: false })
  })
})

describe('POST /api/api-keys', () => {
  it('session partenaire → 403 password_login_required, même avec un mot de passe', async () => {
    mockSession.mockResolvedValue(partnerSession)
    const res = await POST(post({ name: 'Production' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(PASSWORD_LOGIN_REQUIRED)
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled()
  })

  it('session partenaire sans mot de passe → password_login_required (contrôlé avant le mot de passe)', async () => {
    mockSession.mockResolvedValue(partnerSession)
    mockPrisma.user.findUnique.mockResolvedValue({ password: null })
    expect(await (await POST(post({ name: 'Production' }))).json()).toEqual(PASSWORD_LOGIN_REQUIRED)
  })

  it('refuse un compte sans mot de passe (403 password_required)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ password: null })
    const res = await POST(post({ name: 'Production' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(PASSWORD_REQUIRED)
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled()
  })

  it('garde le refus « Compte non approuvé » avant le contrôle du mot de passe', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ password: null })
    mockPrisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1', status: 'PENDING' })
    const res = await POST(post({ name: 'Production' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Compte non approuvé' })
  })

  it('crée la clé avec un mot de passe (201, inchangé)', async () => {
    const res = await POST(post({ name: 'Production' }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.oneTimeReveal).toBe(true)
    expect(body.key.id).toBe('key-1')
  })

  it('compte la limite de 5 et les doublons sur les seules clés manuelles', async () => {
    await POST(post({ name: 'Production' }))
    expect(mockPrisma.apiKey.count).toHaveBeenCalledWith({
      where: { vendorId: 'vendor-1', isActive: true, partnerAppId: null },
    })
    expect(mockPrisma.apiKey.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ vendorId: 'vendor-1', isActive: true, partnerAppId: null }),
    })
  })

  it('garde le refus au-delà de 5 clés manuelles', async () => {
    mockPrisma.apiKey.count.mockResolvedValue(5)
    const res = await POST(post({ name: 'Production' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Maximum 5 clés API actives' })
  })
})

describe('DELETE /api/api-keys/[keyId]', () => {
  it('session partenaire → 403 password_login_required, aucune révocation', async () => {
    mockSession.mockResolvedValue(partnerSession)
    mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'key-1', partnerAppId: null })
    const res = await DELETE(del(), { params })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(PASSWORD_LOGIN_REQUIRED)
    expect(mockPrisma.apiKey.update).not.toHaveBeenCalled()
  })

  it('refuse un compte sans mot de passe (403 password_required)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ password: null })
    mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'key-1', partnerAppId: null })
    const res = await DELETE(del(), { params })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(PASSWORD_REQUIRED)
    expect(mockPrisma.apiKey.update).not.toHaveBeenCalled()
  })

  it('refuse une clé partenaire (409 partner_key), même avec un mot de passe', async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'key-1', partnerAppId: 'app-1' })
    const res = await DELETE(del(), { params })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'Cette clé est gérée par une plateforme partenaire. Déconnectez-la depuis « Applications ».',
      code: 'partner_key',
    })
    expect(mockPrisma.apiKey.update).not.toHaveBeenCalled()
  })

  it('révoque une clé manuelle avec un mot de passe (inchangé)', async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'key-1', partnerAppId: null })
    const res = await DELETE(del(), { params })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(mockPrisma.apiKey.update).toHaveBeenCalledWith({
      where: { id: 'key-1' },
      data: { isActive: false },
    })
  })

  it('garde le 404 pour une clé inconnue', async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValue(null)
    const res = await DELETE(del(), { params })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Clé introuvable' })
  })
})
