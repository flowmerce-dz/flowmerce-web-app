import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { DeliveryCapabilities, DeliveryProviderAdapter } from '@/lib/delivery/types'

// Registre remplacé : un transporteur dont on choisit les capacités.
const h = vi.hoisted(() => ({
  capabilities: {} as DeliveryCapabilities,
}))

vi.mock('@/lib/delivery/adapters', () => ({
  DELIVERY_ADAPTERS: { ZR_EXPRESS: { get capabilities() { return h.capabilities } } },
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: vi.fn() }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { availableActions } from '@/lib/delivery/operations'

const ALL: DeliveryCapabilities = {
  verifyShipment: true, exchange: true, refund: true, repairPickup: true, resend: true, autoWebhook: true, polling: true,
}

const claim = (aiDecision: string, deliveryOperations: Parameters<typeof availableActions>[0]['deliveryOperations'] = []) => ({
  status:   'APPROVED',
  aiDecision,
  shipment: { provider: 'ZR_EXPRESS', externalParcelId: 'p1', verificationStatus: 'VERIFIED' },
  deliveryOperations,
})

describe('availableActions — capacités du transporteur', () => {
  beforeEach(() => { h.capabilities = { ...ALL } })

  it('toutes les capacités : comportement inchangé', () => {
    expect(availableActions(claim('Exchange'), true)).toEqual(['EXCHANGE'])
    expect(availableActions(claim('Refund'), true)).toEqual(['REFUND'])
    expect(availableActions(claim('Repair'), true)).toEqual(['REPAIR_PICKUP'])
  })

  it('opération non prise en charge : jamais proposée', () => {
    h.capabilities = { ...ALL, exchange: false, refund: false, repairPickup: false }
    expect(availableActions(claim('Exchange'), true)).toEqual([])
    expect(availableActions(claim('Refund'), true)).toEqual([])
    expect(availableActions(claim('Repair'), true)).toEqual([])
  })

  it('renvoi non pris en charge : la réparation s\'arrête à la récupération', () => {
    h.capabilities = { ...ALL, resend: false }
    const pickupDone = [{ type: 'REPAIR_PICKUP' as const, requestStatus: 'CREATED' as const, logisticStatus: 'COMPLETED', updatedAt: new Date() }]
    expect(availableActions(claim('Repair', pickupDone), true)).toEqual([])
  })

  it('transporteur inconnu de Flowmerce : rien', () => {
    expect(availableActions({ ...claim('Exchange'), shipment: { provider: 'AUTRE', externalParcelId: 'p1', verificationStatus: 'VERIFIED' } }, true)).toEqual([])
  })
})

describe('adaptateurs réels — cohérence du contrat', () => {
  it('capacités alignées sur ce que chaque adaptateur implémente', async () => {
    const { DELIVERY_ADAPTERS } = await vi.importActual<{
      DELIVERY_ADAPTERS: Record<string, DeliveryProviderAdapter<unknown>>
    }>('@/lib/delivery/adapters')

    for (const [provider, adapter] of Object.entries(DELIVERY_ADAPTERS)) {
      expect({ provider, autoWebhook: adapter.capabilities.autoWebhook })
        .toEqual({ provider, autoWebhook: adapter.webhook?.mode === 'auto' })
      expect({ provider, polling: adapter.capabilities.polling })
        .toEqual({ provider, polling: typeof adapter.fetchParcelStatus === 'function' })
    }
  })

  it('ZR Express : toutes les capacités sauf la récupération à réparer (étape manuelle), webhook automatique', async () => {
    const { DELIVERY_ADAPTERS } = await vi.importActual<{
      DELIVERY_ADAPTERS: Record<string, DeliveryProviderAdapter<unknown>>
    }>('@/lib/delivery/adapters')
    expect(DELIVERY_ADAPTERS.ZR_EXPRESS.capabilities).toEqual({ ...ALL, repairPickup: false })
    expect(DELIVERY_ADAPTERS.ZR_EXPRESS.manualSteps).toEqual({ REPAIR_PICKUP: 'PRODUCT_RECEIVED' })
    expect(DELIVERY_ADAPTERS.ZR_EXPRESS.webhook?.mode).toBe('auto')
    expect(DELIVERY_ADAPTERS.ZR_EXPRESS.parcelPhase('livre')).toBe('DELIVERED')
  })
})
