// Inscription publique fermée : la route répond 403 sans rien créer.

import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mockPrisma = { user: { findUnique: vi.fn(), create: vi.fn() } }
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

describe('POST /api/vendors/register', () => {
  it('renvoie 403 et ne crée aucun compte', async () => {
    const { POST } = await import('@/app/api/vendors/register/route')
    const res = await POST(new NextRequest('http://localhost:3000/api/vendors/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Amina', email: 'amina@example.com', password: 'motdepasse123',
        companyName: 'Boutique', phone: '0555123456', address: 'Alger centre', categories: ['Clothing'],
      }),
    }))

    expect(res.status).toBe(403)
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled()
    expect(mockPrisma.user.create).not.toHaveBeenCalled()
  })
})
