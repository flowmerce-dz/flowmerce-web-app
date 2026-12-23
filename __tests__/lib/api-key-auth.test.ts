import { describe, it, expect, vi, beforeEach } from 'vitest'

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { apiKey: { findUnique } } }))
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import { validateApiKey } from '@/lib/api-key-auth'

function record(over: Record<string, unknown> = {}) {
  return {
    id: 'k1',
    vendorId: 'v1',
    isActive: true,
    partnerAppId: null,
    partnerApp: null,
    vendor: { status: 'APPROVED', returnPolicy: null },
    ...over,
  }
}

async function body(res: Response) {
  return { status: res.status, json: await res.json() }
}

describe('validateApiKey', () => {
  beforeEach(() => { findUnique.mockReset() })

  it('refuse une clé absente (401)', async () => {
    const r = await validateApiKey(null)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(await body(r.response)).toEqual({ status: 401, json: { error: 'Clé API manquante' } })
  })

  it('renvoie 503 si la base échoue', async () => {
    findUnique.mockRejectedValue(new Error('db'))
    const r = await validateApiKey('flk_x')
    if (r.ok) throw new Error('attendu un refus')
    expect(r.response.status).toBe(503)
    expect(r.response.headers.get('Retry-After')).toBe('30')
  })

  it('refuse une clé inconnue (401)', async () => {
    findUnique.mockResolvedValue(null)
    const r = await validateApiKey('flk_x')
    if (r.ok) throw new Error('attendu un refus')
    expect(await body(r.response)).toEqual({ status: 401, json: { error: 'Clé API invalide ou révoquée' } })
  })

  it('refuse une clé révoquée de partenaire (401)', async () => {
    findUnique.mockResolvedValue(record({ isActive: false, partnerAppId: 'p1', partnerApp: { status: 'SUSPENDED' } }))
    const r = await validateApiKey('flk_x')
    if (r.ok) throw new Error('attendu un refus')
    expect(await body(r.response)).toEqual({ status: 401, json: { error: 'Clé API invalide ou révoquée' } })
  })

  it('refuse un vendeur non approuvé (403)', async () => {
    findUnique.mockResolvedValue(record({ vendor: { status: 'PENDING', returnPolicy: null } }))
    const r = await validateApiKey('flk_x')
    if (r.ok) throw new Error('attendu un refus')
    expect(await body(r.response)).toEqual({ status: 403, json: { error: 'Compte vendeur non approuvé' } })
  })

  it('accepte une clé manuelle approuvée', async () => {
    findUnique.mockResolvedValue(record())
    const r = await validateApiKey('flk_x')
    expect(r.ok).toBe(true)
  })

  it('accepte une clé de partenaire APPROVED', async () => {
    findUnique.mockResolvedValue(record({ partnerAppId: 'p1', partnerApp: { status: 'APPROVED' } }))
    const r = await validateApiKey('flk_x')
    expect(r.ok).toBe(true)
  })

  it.each(['SUSPENDED', 'PENDING'])('refuse une clé dont le partenaire est %s (403)', async (status) => {
    findUnique.mockResolvedValue(record({ partnerAppId: 'p1', partnerApp: { status } }))
    const r = await validateApiKey('flk_x')
    if (r.ok) throw new Error('attendu un refus')
    expect(await body(r.response)).toEqual({ status: 403, json: { error: 'Plateforme partenaire suspendue' } })
  })

  it('inclut le statut et les adresses du partenaire dans la requête', async () => {
    findUnique.mockResolvedValue(record())
    await validateApiKey('flk_x')
    expect(findUnique.mock.calls[0][0].include.partnerApp).toEqual({ select: { status: true, redirectUris: true } })
  })
})
