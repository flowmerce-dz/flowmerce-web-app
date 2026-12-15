// POST /api/vendors/create-profile : un admin crée son propre profil vendeur,
// avec la validation partagée des catégories.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mockPrisma = { vendor: { findUnique: vi.fn(), create: vi.fn(), findMany: vi.fn().mockResolvedValue([]) } }
const mockSession = vi.fn()

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/getSession', () => ({ getSessionFromRequest: () => mockSession() }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const BODY = { companyName: 'Flowmerce', phone: '0555123456', address: 'Alger centre' }

async function post(body: unknown) {
  const { POST } = await import('@/app/api/vendors/create-profile/route')
  return POST(new NextRequest('http://localhost:3000/api/vendors/create-profile', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSession.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } })
  mockPrisma.vendor.findUnique.mockResolvedValue(null)
  mockPrisma.vendor.create.mockResolvedValue({ id: 'v-1' })
})

describe('POST /api/vendors/create-profile', () => {
  it('enregistre les catégories choisies, sans doublon', async () => {
    const res = await post({ ...BODY, categories: ['Shoes', 'Books', 'Shoes'] })
    expect(res.status).toBe(201)
    expect(mockPrisma.vendor.create.mock.calls[0][0].data.vendorCategories).toEqual(['Shoes', 'Books'])
  })

  it.each([[[]], [['fashion']]])('refuse %j', async (categories) => {
    expect((await post({ ...BODY, categories })).status).toBe(400)
    expect(mockPrisma.vendor.create).not.toHaveBeenCalled()
  })
})
