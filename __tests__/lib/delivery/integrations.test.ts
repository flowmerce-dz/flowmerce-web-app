import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { randomBytes } from 'node:crypto'

const { mockPrisma, mockEnv, mockVerify, mockLog, mockRateLimit } = vi.hoisted(() => ({
  mockEnv: {} as Record<string, unknown>,
  mockRateLimit: vi.fn(),
  mockVerify: vi.fn(),
  mockLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  mockPrisma: {
    deliveryIntegration: {
      upsert: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(),
      // Suivi automatique (tracking-webhooks) : aucune ligne existante par défaut.
      findUnique: vi.fn().mockResolvedValue(null), updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  },
}))

vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mockRateLimit }))
vi.mock('@/lib/delivery/zr-express/client', () => ({
  verifyCredentials:      mockVerify,
  createWebhookEndpoint:  vi.fn(),
  getWebhookSecret:       vi.fn(),
  deleteWebhookEndpoint:  vi.fn(),
  ZR_WEBHOOK_EVENT_TYPES: ['parcel.state.updated', 'parcel.isReturn.updated'],
  ZrExpressError:         class extends Error {},
}))

import { decrypt, encrypt } from '@/lib/crypto/encryption'
import {
  connectDeliveryIntegration,
  deleteDeliveryIntegration,
  listDeliveryIntegrations,
} from '@/lib/delivery/integrations'

const SECRET = 'sk_zr_' + 'z'.repeat(30) + 'WXYZ'
const TENANT = '3f1c2b9e-6a4d-4e8f-9b2a-1c3d5e7f9a0b'
const input = { secretKey: SECRET, tenantId: TENANT }

const allLogged = () => JSON.stringify([...mockLog.info.mock.calls, ...mockLog.warn.mock.calls, ...mockLog.error.mock.calls])

describe('lib/delivery/integrations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.deliveryIntegration.findUnique.mockResolvedValue(null)
    mockPrisma.deliveryIntegration.updateMany.mockResolvedValue({ count: 0 })
    mockEnv.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
    mockRateLimit.mockResolvedValue(true)
  })

  describe('connexion', () => {
    it('identifiants valides → upsert chiffré, scoping (vendorId, provider)', async () => {
      mockVerify.mockResolvedValue({ ok: true, accountName: 'Ma Boutique' })
      expect(await connectDeliveryIntegration('vendorA', 'ZR_EXPRESS', input)).toEqual({ ok: true })

      expect(mockVerify).toHaveBeenCalledWith(SECRET, TENANT)
      const arg = mockPrisma.deliveryIntegration.upsert.mock.calls[0][0]
      expect(arg.where).toEqual({ vendorId_provider: { vendorId: 'vendorA', provider: 'ZR_EXPRESS' } })
      expect(arg.create.externalAccountName).toBe('Ma Boutique')
      expect(arg.create.verifiedAt).toBeInstanceOf(Date)
      expect(arg.create.isActive).toBe(true)
      expect(JSON.stringify(arg)).not.toContain(SECRET)
      expect(JSON.parse(decrypt(arg.create.credentials, 'delivery:vendorA:ZR_EXPRESS'))).toEqual(input)
      expect(allLogged()).not.toContain(SECRET)
    })

    it.each([
      ['invalid_key', 'Clé API invalide ou expirée'],
      ['tenant_mismatch', 'Tenant ID ne correspond pas à cette clé'],
      ['unreachable', 'ZR Express injoignable, réessayez'],
    ])('%s → message attendu, aucune écriture', async (reason, message) => {
      mockVerify.mockResolvedValue({ ok: false, reason })
      expect(await connectDeliveryIntegration('vendorA', 'ZR_EXPRESS', input)).toEqual({ ok: false, message })
      expect(mockPrisma.deliveryIntegration.upsert).not.toHaveBeenCalled()
      expect(message).not.toContain(SECRET)
      expect(allLogged()).not.toContain(SECRET)
    })

    it('champ manquant → erreur de validation, ni appel ZR ni écriture', async () => {
      const res = await connectDeliveryIntegration('vendorA', 'ZR_EXPRESS', { secretKey: '  ', tenantId: TENANT })
      expect(res).toEqual({ ok: false, message: 'Renseignez la Secret Key.' })
      expect(mockVerify).not.toHaveBeenCalled()
      expect(mockPrisma.deliveryIntegration.upsert).not.toHaveBeenCalled()
    })

    it('limite de débit : clé delivery-connect par marchand, 5 essais / 15 min, vérifiée AVANT le transporteur', async () => {
      mockVerify.mockResolvedValue({ ok: true, accountName: 'Ma Boutique' })
      await connectDeliveryIntegration('vendorA', 'ZR_EXPRESS', input)
      expect(mockRateLimit).toHaveBeenCalledWith('delivery-connect:vendorA', 5, 15 * 60_000)
      expect(mockRateLimit.mock.invocationCallOrder[0]).toBeLessThan(mockVerify.mock.invocationCallOrder[0])
    })

    it('limite atteinte → message clair, ni appel au transporteur ni écriture', async () => {
      mockRateLimit.mockResolvedValue(false)
      const res = await connectDeliveryIntegration('vendorA', 'ZR_EXPRESS', input)
      expect(res).toEqual({ ok: false, message: 'Trop de tentatives de connexion. Réessayez dans 15 minutes.' })
      expect(mockVerify).not.toHaveBeenCalled()
      expect(mockPrisma.deliveryIntegration.upsert).not.toHaveBeenCalled()
      expect(mockLog.warn).toHaveBeenCalledWith('delivery.connect_rate_limited', { provider: 'ZR_EXPRESS', vendorId: 'vendorA' })
    })

    it('formulaire invalide : ne consomme pas d’essai', async () => {
      await connectDeliveryIntegration('vendorA', 'ZR_EXPRESS', { secretKey: '  ', tenantId: TENANT })
      expect(mockRateLimit).not.toHaveBeenCalled()
    })

    it('clé de chiffrement absente → erreur explicite journalisée, ni appel ZR ni écriture', async () => {
      delete mockEnv.INTEGRATION_ENCRYPTION_KEY
      const res = await connectDeliveryIntegration('vendorA', 'ZR_EXPRESS', input)
      expect(res.ok).toBe(false)
      expect(mockVerify).not.toHaveBeenCalled()
      expect(mockPrisma.deliveryIntegration.upsert).not.toHaveBeenCalled()
      expect(mockLog.error).toHaveBeenCalledWith('delivery.encryption_key_missing', expect.anything())
    })
  })

  describe('lecture', () => {
    it('ne lit que les lignes du marchand et renvoie la Secret Key masquée', async () => {
      mockPrisma.deliveryIntegration.findMany.mockResolvedValue([{
        provider: 'ZR_EXPRESS',
        credentials: encrypt(JSON.stringify(input), 'delivery:vendorA:ZR_EXPRESS'),
        externalAccountName: 'Ma Boutique',
        verifiedAt: new Date('2026-12-06T10:00:00Z'),
      }])

      const [view] = await listDeliveryIntegrations('vendorA')
      expect(mockPrisma.deliveryIntegration.findMany.mock.calls[0][0].where).toEqual({ vendorId: 'vendorA', isActive: true })
      expect(view.accountName).toBe('Ma Boutique')
      expect(view.unreadable).toBe(false)
      expect(view.fields).toEqual([
        { label: 'Tenant ID', value: TENANT },
        { label: 'Secret Key', value: '••••••••WXYZ' },
      ])
      expect(JSON.stringify(view)).not.toContain(SECRET)
    })

    it("ligne d'un autre marchand (contexte différent) → illisible, rien n'est exposé", async () => {
      mockPrisma.deliveryIntegration.findMany.mockResolvedValue([{
        provider: 'ZR_EXPRESS',
        credentials: encrypt(JSON.stringify(input), 'delivery:vendorB:ZR_EXPRESS'),
        externalAccountName: 'B',
        verifiedAt: null,
      }])
      const [view] = await listDeliveryIntegrations('vendorA')
      expect(view.unreadable).toBe(true)
      expect(view.fields).toEqual([])
    })
  })

  it('déconnexion : suppression limitée au marchand', async () => {
    mockPrisma.deliveryIntegration.deleteMany.mockResolvedValue({ count: 1 })
    await deleteDeliveryIntegration('vendorA', 'ZR_EXPRESS')
    expect(mockPrisma.deliveryIntegration.deleteMany).toHaveBeenCalledWith({ where: { vendorId: 'vendorA', provider: 'ZR_EXPRESS' } })
  })
})

// ── Ecotrack : société choisie dans la liste, clé enregistrée en clair ───────
describe('connexion Ecotrack (faux serveur, aucun appel réel)', () => {
  const ECO_TOKEN = 'eco_' + 'e'.repeat(36)

  beforeEach(async () => {
    vi.clearAllMocks()
    mockPrisma.deliveryIntegration.findUnique.mockResolvedValue(null)
    mockEnv.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
    mockRateLimit.mockResolvedValue(true)
    const { resetEcotrackLimiter } = await import('@/lib/delivery/ecotrack/rate-limit')
    resetEcotrackLimiter()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('token valide sur l’hôte de la société : carrierKey et identifiants chiffrés enregistrés', async () => {
    const { createFakeEcotrack } = await import('./fake-ecotrack')
    const fake = createFakeEcotrack({ 'platform.dhd-dz.com': ECO_TOKEN })
    vi.stubGlobal('fetch', vi.fn(fake.fetch))

    const form = { company: 'dhd', apiToken: ECO_TOKEN, selfValidate: 'on', host: 'evil.example' }
    expect(await connectDeliveryIntegration('vendorA', 'ECOTRACK', form)).toEqual({ ok: true })

    expect(fake.state.requests.map((r) => r.url.host)).toEqual(['platform.dhd-dz.com'])
    const arg = mockPrisma.deliveryIntegration.upsert.mock.calls[0][0]
    expect(arg.create.carrierKey).toBe('dhd')
    expect(arg.update.carrierKey).toBe('dhd')
    expect(JSON.stringify(arg)).not.toContain(ECO_TOKEN)
    expect(JSON.parse(decrypt(arg.create.credentials, 'delivery:vendorA:ECOTRACK')))
      .toEqual({ company: 'dhd', apiToken: ECO_TOKEN, selfValidate: true })
    expect(allLogged()).not.toContain(ECO_TOKEN)
  })

  it('société hors liste : erreur de validation, aucun appel, aucune écriture', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const res = await connectDeliveryIntegration('vendorA', 'ECOTRACK', { company: 'https://evil.example', apiToken: ECO_TOKEN })
    expect(res.ok).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(mockPrisma.deliveryIntegration.upsert).not.toHaveBeenCalled()
  })
})
