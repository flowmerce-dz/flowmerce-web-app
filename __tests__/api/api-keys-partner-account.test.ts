// Compte créé par une plateforme partenaire : pas de clés API, même avec un mot de
// passe et une connexion directe. La page est masquée ; l'API refuse aussi.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { mockPrisma, mockSession } = vi.hoisted(() => ({
  mockPrisma: {
    user:   { findUnique: vi.fn() },
    vendor: { findUnique: vi.fn() },
    apiKey: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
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

const PARTNER_ACCOUNT = {
  error: 'Ce compte est relié à une plateforme partenaire : il n’utilise pas de clés API.',
  code: 'partner_account',
}

const post = () => new NextRequest('http://localhost:3000/api/api-keys', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Production' }),
})

beforeEach(() => {
  vi.clearAllMocks()
  // Connexion directe par mot de passe : seule l'origine du compte le distingue.
  mockSession.mockResolvedValue({ user: { id: 'user-1', role: 'VENDOR', authMethod: 'password' } })
  mockPrisma.user.findUnique.mockResolvedValue({ password: '$2a$12$hash', createdViaPartnerAppId: 'app-1' })
  mockPrisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1', status: 'APPROVED' })
  mockPrisma.apiKey.findMany.mockResolvedValue([])
  mockPrisma.apiKey.count.mockResolvedValue(0)
  mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'key-1', partnerAppId: null })
})

describe('compte créé par une plateforme partenaire', () => {
  it('GET : refusé, aucune clé lue', async () => {
    const res = await GET(new NextRequest('http://localhost:3000/api/api-keys'))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(PARTNER_ACCOUNT)
    expect(mockPrisma.apiKey.findMany).not.toHaveBeenCalled()
  })

  it('POST : refusé, aucune clé créée', async () => {
    const res = await POST(post())
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(PARTNER_ACCOUNT)
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled()
  })

  it('DELETE : refusé, aucune clé modifiée', async () => {
    const res = await DELETE(new NextRequest('http://localhost:3000/api/api-keys/key-1', { method: 'DELETE' }), { params: Promise.resolve({ keyId: 'key-1' }) })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(PARTNER_ACCOUNT)
    expect(mockPrisma.apiKey.update).not.toHaveBeenCalled()
  })
})
