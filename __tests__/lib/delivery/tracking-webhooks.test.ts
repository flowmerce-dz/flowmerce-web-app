import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { createFakeDb, type FakeDb } from './fake-db'
import { createFakeZr, FAKE_SECRET, FAKE_TENANT, FAKE_WEBHOOK_SECRET } from './fake-zr'

const h = vi.hoisted(() => ({
  db:         null as unknown as FakeDb,
  mockEnv:    {} as Record<string, unknown>,
  mockVerify: vi.fn(),
  mockLog:    { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/env', () => ({ env: h.mockEnv }))
vi.mock('@/lib/prisma', () => ({ get prisma() { return h.db.prisma } }))
vi.mock('@/lib/logger', () => ({ log: h.mockLog }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => true }))
vi.mock('@/lib/delivery/zr-express/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/delivery/zr-express/client')>()),
  verifyCredentials: h.mockVerify,
}))

import { decrypt } from '@/lib/crypto/encryption'
import { connectDeliveryIntegration, deleteDeliveryIntegration, listDeliveryIntegrations } from '@/lib/delivery/integrations'
import { registerTrackingWebhook, webhookSecretContext } from '@/lib/delivery/tracking-webhooks'

const VENDOR = 'vendorA'
const BASE   = 'https://www.flowmerce-dz.com'
const input  = { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT }
let zr: ReturnType<typeof createFakeZr>

const row = () => h.db.t.integrations[0]
const allLogged = () =>
  JSON.stringify([...h.mockLog.info.mock.calls, ...h.mockLog.warn.mock.calls, ...h.mockLog.error.mock.calls])

beforeEach(() => {
  vi.clearAllMocks()
  h.db = createFakeDb()
  zr = createFakeZr()
  vi.stubGlobal('fetch', vi.fn(zr.fetch))
  vi.stubEnv('PUBLIC_WEBHOOK_BASE_URL', `${BASE}/`)
  h.mockEnv.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  h.mockVerify.mockResolvedValue({ ok: true, accountName: 'Ma Boutique' })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('enregistrement à la connexion', () => {
  it('juste après la vérification : endpoint déclaré, secret chiffré, suivi actif', async () => {
    expect(await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)).toEqual({ ok: true })

    const [create] = zr.callsTo('webhook-create')
    expect(create.body).toEqual({
      url:         `${BASE}/api/webhooks/zr/${row().id}`,
      description: expect.any(String),
      eventTypes:  ['parcel.state.updated', 'parcel.isReturn.updated'],
      headers:     { 'X-Flowmerce-Integration': row().id },
    })
    expect(create.headers['x-tenant']).toBe(FAKE_TENANT)
    expect(row()).toMatchObject({
      webhookStatus:     'ACTIVE',
      webhookEndpointId: expect.stringMatching(/^ep_/),
      webhookUrl:        `${BASE}/api/webhooks/zr/${row().id}`,
    })
    expect([...zr.endpoints.values()][0].url).toBe(`${BASE}/api/webhooks/zr/${row().id}`)
    expect((await listDeliveryIntegrations(VENDOR))[0].tracking).toBe('active')
    expect(row().webhookSecret).not.toContain('whsec_')
    expect(decrypt(row().webhookSecret as string, webhookSecretContext(VENDOR, 'ZR_EXPRESS'))).toBe(FAKE_WEBHOOK_SECRET)
    expect(zr.endpoints.size).toBe(1)
  })

  it('échec de déclaration : intégration connectée, suivi indisponible ; « Activer » réessaie', async () => {
    zr.fail({ kind: 'status', status: 503, on: 'webhook-create' })
    expect(await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)).toEqual({ ok: true })
    expect(row()).toMatchObject({ isActive: true, webhookStatus: 'UNAVAILABLE', webhookEndpointId: null, webhookSecret: null, webhookUrl: null })
    expect((await listDeliveryIntegrations(VENDOR))[0].tracking).toBe('unavailable')

    zr.fail(null)
    expect(await registerTrackingWebhook(VENDOR, 'ZR_EXPRESS')).toEqual({ ok: true })
    expect(row().webhookStatus).toBe('ACTIVE')
    expect(zr.endpoints.size).toBe(1)
  })

  it('secret illisible : l’endpoint créé est supprimé chez ZR (aucun orphelin)', async () => {
    zr.fail({ kind: 'status', status: 500, on: 'webhook-secret' })
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    expect(zr.callsTo('webhook-delete')).toHaveLength(1)
    expect(zr.endpoints.size).toBe(0)
    expect(row().webhookStatus).toBe('UNAVAILABLE')
  })

  it('PUBLIC_WEBHOOK_BASE_URL absente : aucun appel webhook, suivi indisponible', async () => {
    vi.stubEnv('PUBLIC_WEBHOOK_BASE_URL', '')
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    expect(zr.callsTo('webhook-create')).toHaveLength(0)
    expect(row().webhookStatus).toBe('UNAVAILABLE')
    const res = await registerTrackingWebhook(VENDOR, 'ZR_EXPRESS')
    expect(res.ok).toBe(false)
  })

  it('clé refusée (401) à la déclaration : intégration à reconnecter', async () => {
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    zr.fail({ kind: 'status', status: 401, on: 'webhook-create' })
    expect(await registerTrackingWebhook(VENDOR, 'ZR_EXPRESS')).toMatchObject({ ok: false })
    expect(row()).toMatchObject({ verifiedAt: null, webhookStatus: 'UNAVAILABLE' })
  })

  it('« Activer » sur un suivi déjà actif : l’ancien endpoint est remplacé, jamais doublé', async () => {
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    const first = row().webhookEndpointId
    await registerTrackingWebhook(VENDOR, 'ZR_EXPRESS')
    expect(zr.callsTo('webhook-delete')[0].path).toContain(String(first))
    expect(zr.endpoints.size).toBe(1)
    expect(row().webhookEndpointId).not.toBe(first)
  })
})

describe('intégrations déjà enregistrées avec l’ancienne URL (sans identifiant)', () => {
  // État laissé par la migration : endpoint actif chez ZR vers /api/webhooks/zr,
  // colonne webhookUrl à NULL.
  async function legacyIntegration() {
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    const oldId = row().webhookEndpointId as string
    zr.endpoints.get(oldId)!.url = `${BASE}/api/webhooks/zr`
    row().webhookUrl = null
    zr.calls.length = 0
    return oldId
  }

  it('suivi affiché « à réactiver », bouton proposé', async () => {
    await legacyIntegration()
    expect((await listDeliveryIntegrations(VENDOR))[0].tracking).toBe('outdated')
  })

  it('« Activer le suivi automatique » supprime l’ancien endpoint puis crée le nouveau', async () => {
    const oldId = await legacyIntegration()
    expect(await registerTrackingWebhook(VENDOR, 'ZR_EXPRESS')).toEqual({ ok: true })

    const order = zr.calls.map((c) => `${c.method} ${c.path}`)
    expect(order).toEqual([
      `DELETE /api/v1/webhooks/endpoints/${oldId}`,
      'POST /api/v1/webhooks/endpoints',
      expect.stringMatching(/^GET \/api\/v1\/webhooks\/endpoints\/ep_.+\/secret$/),
    ])
    expect(zr.callsTo('webhook-create')[0].body).toMatchObject({ url: `${BASE}/api/webhooks/zr/${row().id}` })
    expect(zr.endpoints.size).toBe(1)
    expect(zr.endpoints.has(oldId)).toBe(false)
    expect(row()).toMatchObject({ webhookStatus: 'ACTIVE', webhookUrl: `${BASE}/api/webhooks/zr/${row().id}` })
    expect((await listDeliveryIntegrations(VENDOR))[0].tracking).toBe('active')
  })

  it('échec de recréation : ancien endpoint quand même supprimé, suivi indisponible, bouton toujours là', async () => {
    const oldId = await legacyIntegration()
    zr.fail({ kind: 'status', status: 503, on: 'webhook-create' })
    expect((await registerTrackingWebhook(VENDOR, 'ZR_EXPRESS')).ok).toBe(false)
    expect(zr.endpoints.has(oldId)).toBe(false)
    expect(row()).toMatchObject({ webhookStatus: 'UNAVAILABLE', webhookEndpointId: null, webhookUrl: null })
    expect((await listDeliveryIntegrations(VENDOR))[0].tracking).toBe('unavailable')
  })

  it('changement de PUBLIC_WEBHOOK_BASE_URL : l’endpoint existant devient « à réactiver »', async () => {
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    vi.stubEnv('PUBLIC_WEBHOOK_BASE_URL', 'https://nouveau.flowmerce-dz.com')
    expect((await listDeliveryIntegrations(VENDOR))[0].tracking).toBe('outdated')
  })
})

describe('modification de la clé', () => {
  it('l’ancien endpoint est supprimé, puis le nouveau enregistré', async () => {
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    const oldId = row().webhookEndpointId as string

    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    const del = zr.callsTo('webhook-delete')
    expect(del).toHaveLength(1)
    expect(del[0].path).toBe(`/api/v1/webhooks/endpoints/${oldId}`)
    const order = zr.calls.map((c) => `${c.method} ${c.path}`)
    expect(order.findIndex((c) => c.startsWith('DELETE'))).toBeLessThan(order.lastIndexOf('POST /api/v1/webhooks/endpoints'))
    expect(zr.endpoints.size).toBe(1)
    expect(row()).toMatchObject({ webhookStatus: 'ACTIVE' })
    expect(row().webhookEndpointId).not.toBe(oldId)
  })
})

describe('déconnexion', () => {
  it('DELETE de l’endpoint, puis suppression de l’intégration', async () => {
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    await deleteDeliveryIntegration(VENDOR, 'ZR_EXPRESS')
    expect(zr.callsTo('webhook-delete')).toHaveLength(1)
    expect(zr.endpoints.size).toBe(0)
    expect(h.db.t.integrations).toHaveLength(0)
  })

  it('ZR injoignable : la déconnexion aboutit quand même', async () => {
    await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
    zr.fail({ kind: 'network', on: 'webhook-delete' })
    await expect(deleteDeliveryIntegration(VENDOR, 'ZR_EXPRESS')).resolves.toBeUndefined()
    expect(h.db.t.integrations).toHaveLength(0)
  })
})

it('ni clé ni secret de webhook dans les journaux', async () => {
  await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
  await connectDeliveryIntegration(VENDOR, 'ZR_EXPRESS', input)
  await deleteDeliveryIntegration(VENDOR, 'ZR_EXPRESS')
  const logged = allLogged()
  expect(logged).not.toContain(FAKE_SECRET)
  expect(logged).not.toContain(FAKE_WEBHOOK_SECRET)
})
