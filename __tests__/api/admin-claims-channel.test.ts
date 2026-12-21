// GET /api/admin/claims : canal d'arrivée de chaque réclamation (nom du
// partenaire, « API » ou « Inconnu ») et filtre `?channel=`, réservés au
// super-admin.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({
  auth:          vi.fn(),
  claimFindMany: vi.fn(),
  keyFindMany:   vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ auth: m.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    claim:  { findMany: m.claimFindMany },
    apiKey: { findMany: m.keyFindMany },
  },
}))

import { GET } from '@/app/api/admin/claims/route'

function claim(id: string, apiKeyId: string | null) {
  return {
    id, apiKeyId,
    orderId: `YC-${id}`, customerId: null, fraudScore: 0, productName: 'Robe', orderDate: null,
    createdAt: new Date('2026-12-01T10:00:00Z'), type: 'REFUND', aiDecision: null,
    resolutionSource: null, resolvedBy: null, resolvedAt: null, mlInput: null,
    exportedToML: false, exportedAt: null, vendor: { companyName: 'Boutique X' },
  }
}

const CLAIMS = [
  claim('c1', 'k_youcan'),
  claim('c2', 'k_youcan_old'),
  claim('c3', 'k_api'),
  claim('c4', null),
  claim('c5', 'k_supprimee'),
  claim('c6', 'k_shopify'),
]

const KEYS = [
  { id: 'k_youcan',     partnerAppId: 'pa_yc', partnerApp: { name: 'YouCan' } },
  // Ancienne clé YouCan, désactivée à la reconnexion : toujours YouCan.
  { id: 'k_youcan_old', partnerAppId: 'pa_yc', partnerApp: { name: 'YouCan' } },
  { id: 'k_api',        partnerAppId: null,    partnerApp: null },
  { id: 'k_shopify',    partnerAppId: 'pa_sh', partnerApp: { name: 'Shopify' } },
]

function get(query = '') {
  return GET(new Request(`http://localhost/api/admin/claims${query}`))
}

beforeEach(() => {
  vi.clearAllMocks()
  m.auth.mockResolvedValue({ user: { role: 'ADMIN', email: 'admin@flowmerce.dz' } })
  m.claimFindMany.mockResolvedValue(CLAIMS)
  m.keyFindMany.mockResolvedValue(KEYS)
})

describe('GET /api/admin/claims — canal', () => {
  it('chaque réclamation porte son canal, avec une seule lecture des clés', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const { claims } = await res.json()

    expect(claims.map((c: { id: string; channel: string }) => [c.id, c.channel])).toEqual([
      ['c1', 'YouCan'],
      ['c2', 'YouCan'],
      ['c3', 'API'],
      ['c4', 'Inconnu'],
      ['c5', 'Inconnu'],
      ['c6', 'Shopify'],
    ])
    expect(m.claimFindMany.mock.calls[0][0].select).toMatchObject({ apiKeyId: true })
    expect(m.keyFindMany).toHaveBeenCalledTimes(1)
    // La ligne ML reste inchangée à côté du canal.
    expect(claims[0].row).toMatchObject({ Order_ID: 'YC-c1', Shop_Name: 'Boutique X' })
  })

  it.each([
    ['YouCan',  ['c1', 'c2']],
    ['API',     ['c3']],
    ['Inconnu', ['c4', 'c5']],
    ['Shopify', ['c6']],
    ['Autre',   []],
  ])('filtre ?channel=%s', async (channel, ids) => {
    const res = await get(`?channel=${encodeURIComponent(channel)}`)
    const { claims } = await res.json()
    expect(claims.map((c: { id: string }) => c.id)).toEqual(ids)
  })

  it('filtre vide : toutes les réclamations', async () => {
    const { claims } = await (await get('?channel=')).json()
    expect(claims).toHaveLength(CLAIMS.length)
  })

  it('aucune réclamation : aucune lecture des clés', async () => {
    m.claimFindMany.mockResolvedValue([])
    const { claims } = await (await get()).json()
    expect(claims).toEqual([])
    expect(m.keyFindMany).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/claims — accès', () => {
  it('sans session : 401, rien n’est lu', async () => {
    m.auth.mockResolvedValue(null)
    const res = await get('?channel=YouCan')
    expect(res.status).toBe(401)
    expect(m.claimFindMany).not.toHaveBeenCalled()
    expect(m.keyFindMany).not.toHaveBeenCalled()
  })

  it.each(['VENDOR', undefined])('rôle %s : 403, rien n’est lu', async (role) => {
    m.auth.mockResolvedValue({ user: { role, email: 'vendeur@boutique.dz' } })
    const res = await get('?channel=YouCan')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Accès refusé' })
    expect(m.claimFindMany).not.toHaveBeenCalled()
    expect(m.keyFindMany).not.toHaveBeenCalled()
  })
})
