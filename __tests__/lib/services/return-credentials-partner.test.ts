import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }))

vi.mock('@/lib/prisma', () => ({
  prisma: { returnSession: { findUnique, update: vi.fn() } },
}))
vi.mock('@/lib/api-key-auth', () => ({ validateApiKey: vi.fn() }))

import { resolveSubmissionContext } from '@/lib/services/return-credentials'

function session(partnerApp: { status: string } | null, partnerAppId: string | null = partnerApp ? 'p1' : null) {
  return {
    token: 'ret_abc',
    expiresAt: new Date(Date.now() + 3_600_000),
    usedAt: null,
    orderId: 'o1',
    vendor: {
      id: 'k1',
      vendorId: 'v1',
      isActive: true,
      partnerAppId,
      partnerApp,
      vendor: { status: 'APPROVED', returnPolicy: null },
    },
  }
}

const req = () => new NextRequest('http://localhost/api/v1/returns', { headers: { 'x-return-token': 'ret_abc' } })

describe('resolveFromSession : plateforme partenaire', () => {
  beforeEach(() => { findUnique.mockReset() })

  it('refuse (403) si le partenaire de la clé est suspendu', async () => {
    findUnique.mockResolvedValue(session({ status: 'SUSPENDED' }))
    const r = await resolveSubmissionContext(req())
    if (r.ok) throw new Error('attendu un refus')
    expect(r.response.status).toBe(403)
    expect(await r.response.json()).toEqual({ error: 'Clé API invalide ou compte non approuvé.' })
  })

  it('résout normalement si le partenaire est APPROVED', async () => {
    findUnique.mockResolvedValue(session({ status: 'APPROVED' }))
    const r = await resolveSubmissionContext(req())
    expect(r.ok).toBe(true)
  })

  it('résout normalement pour une clé manuelle', async () => {
    findUnique.mockResolvedValue(session(null))
    const r = await resolveSubmissionContext(req())
    expect(r.ok).toBe(true)
  })

  it('demande le statut du partenaire dans la requête', async () => {
    findUnique.mockResolvedValue(session(null))
    await resolveSubmissionContext(req())
    expect(findUnique.mock.calls[0][0].include.vendor.include.partnerApp).toEqual({ select: { status: true } })
  })
})
