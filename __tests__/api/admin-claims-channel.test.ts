// GET /api/admin/claims : canal d'arrivée de chaque réclamation (nom du
// partenaire, « API » ou « Inconnu ») et filtre `?channel=`, réservés au
// super-admin.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({
  auth:          vi.fn(),
  claimFindMany: vi.fn(),
  keyFindMany:   vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.test' } }))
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
    dataTrainingConsentAt: null, exportedToML: false, exportedAt: null, vendor: { companyName: 'Boutique X' },
  }
}

const CLAIMS = [
  claim('c1', 'k_youcan'),
  claim('c2', 'k_youcan_old'),
  claim('c3', 'k_api'),
  claim('c4', null),
  claim('c5', 'k_supprimee'),
  claim('c6', 'k_shopify'),
  claim('c7', 'k_partner_api'),
  claim('c8', 'k_youcan_bis'),
]

const KEYS = [
  { id: 'k_youcan',      partnerAppId: 'pa_yc',  partnerApp: { name: 'YouCan' } },
  // Ancienne clé YouCan, désactivée à la reconnexion : toujours YouCan.
  { id: 'k_youcan_old',  partnerAppId: 'pa_yc',  partnerApp: { name: 'YouCan' } },
  { id: 'k_api',         partnerAppId: null,     partnerApp: null },
  { id: 'k_shopify',     partnerAppId: 'pa_sh',  partnerApp: { name: 'Shopify' } },
  // Nom libre et non unique : un partenaire appelé « API », un homonyme de YouCan.
  { id: 'k_partner_api', partnerAppId: 'pa_api', partnerApp: { name: 'API' } },
  { id: 'k_youcan_bis',  partnerAppId: 'pa_yc2', partnerApp: { name: 'YouCan' } },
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

type Row = { id: string; channel: { key: string; label: string } }

describe('GET /api/admin/claims — canal', () => {
  it('chaque réclamation porte son canal (clé stable + libellé), avec une seule lecture des clés', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const { claims } = await res.json()

    expect(claims.map((c: Row) => [c.id, c.channel])).toEqual([
      ['c1', { key: 'partner:pa_yc',  label: 'YouCan' }],
      ['c2', { key: 'partner:pa_yc',  label: 'YouCan' }],
      ['c3', { key: 'api',            label: 'API' }],
      ['c4', { key: 'unknown',        label: 'Inconnu' }],
      ['c5', { key: 'unknown',        label: 'Inconnu' }],
      ['c6', { key: 'partner:pa_sh',  label: 'Shopify' }],
      ['c7', { key: 'partner:pa_api', label: 'API' }],
      ['c8', { key: 'partner:pa_yc2', label: 'YouCan' }],
    ])
    expect(m.claimFindMany.mock.calls[0][0].select).toMatchObject({ apiKeyId: true })
    expect(m.keyFindMany).toHaveBeenCalledTimes(1)
    // La ligne ML ne porte que l'identifiant de la réclamation ; le n° de
    // commande est à côté.
    expect(claims[0].row).toMatchObject({ Order_ID: 'c1', Shop_Name: 'Boutique X' })
    expect(claims[0].orderId).toBe('YC-c1')
  })

  it('exportable seulement avec l’accord du client, une vérité terrain et pas encore exportée', async () => {
    const ok = { dataTrainingConsentAt: new Date(), resolutionSource: 'HUMAN' }
    m.claimFindMany.mockResolvedValue([
      { ...claim('oui', null), ...ok },
      { ...claim('sans-accord', null), ...ok, dataTrainingConsentAt: null },
      { ...claim('modele', null), ...ok, resolutionSource: 'MODEL' },
      { ...claim('deja', null), ...ok, exportedToML: true },
    ])
    const { claims } = await (await get()).json()
    expect(claims.map((c: { id: string; trainingConsent: boolean; exportable: boolean }) =>
      [c.id, c.trainingConsent, c.exportable])).toEqual([
      ['oui', true, true], ['sans-accord', false, false], ['modele', true, false], ['deja', true, false],
    ])
  })

  it.each([
    ['partner:pa_yc',  ['c1', 'c2']],
    ['partner:pa_yc2', ['c8']],          // homonyme de YouCan : canal distinct
    ['api',            ['c3']],          // pas le partenaire appelé « API »
    ['partner:pa_api', ['c7']],
    ['unknown',        ['c4', 'c5']],
    ['partner:pa_sh',  ['c6']],
    ['partner:inexistant', []],
  ])('filtre par clé ?channel=%s', async (channel, ids) => {
    const res = await get(`?channel=${encodeURIComponent(channel)}`)
    const { claims } = await res.json()
    expect(claims.map((c: { id: string }) => c.id)).toEqual(ids)
  })

  it.each(['YouCan', 'API', 'Inconnu'])('un libellé (%s) n’est pas une clé de filtre', async (label) => {
    const { claims } = await (await get(`?channel=${encodeURIComponent(label)}`)).json()
    expect(claims).toEqual([])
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
