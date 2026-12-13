// C8 — Une notification logistique ne part qu'une fois par opération et par
// événement, même déclenchée deux fois (webhook + relevé, deux onglets,
// vérification d'une issue inconnue) : l'envoi est réservé par une mise à
// jour conditionnelle de `createdNotifiedAt` / `completedNotifiedAt` /
// `failedNotifiedAt`.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  stamps:   new Map<string, Date>(),
  email:    vi.fn(),
  tgClient: vi.fn(),
  tgVendor: vi.fn(),
  log:      vi.fn(),
}))

const OP = {
  id: 'op1', type: 'EXCHANGE', amount: 0, provider: 'ZR_EXPRESS', manualStep: null,
  parcels: [{ role: 'NEW', trackingNumber: 'ZR1' }],
  claim: {
    id: 'clm1', vendorId: 'v1', orderId: 'CMD-1', customerName: 'Ahmed', customerEmail: 'client@example.com',
    vendor: { companyName: 'Boutique', user: { email: 'vendeur@example.com' } },
  },
}

vi.mock('@/lib/env', () => ({ env: { TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    deliveryOperation: {
      // Réservation atomique : la date n'est posée que si elle est encore nulle.
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, Date> }) => {
        const field = Object.keys(data)[0]
        const key = `${where.id}:${field}`
        if (where[field] !== null || h.stamps.has(key)) return { count: 0 }
        h.stamps.set(key, data[field])
        return { count: 1 }
      },
      findUnique: async () => OP,
    },
  },
}))
vi.mock('@/lib/email', () => ({ sendEmail: h.email, escapeHtml: (s: string) => s }))
vi.mock('@/lib/services/notification-log', () => ({ logNotification: h.log }))
vi.mock('@/lib/delivery/carrier-label', () => ({ carrierLabel: async () => 'ZR Express' }))
vi.mock('@/lib/telegram/notify', () => ({
  telegramNotifyCustomerLogistics: h.tgClient,
  telegramNotifyVendorLogistics:   h.tgVendor,
  appUrl: (p: string) => `https://app.example${p}`,
}))

import {
  notifyOperationCompleted,
  notifyOperationCreated,
  notifyOperationFailed,
} from '@/lib/services/logistics-notification'

beforeEach(() => {
  vi.clearAllMocks()
  h.stamps.clear()
  h.email.mockResolvedValue(undefined)
})

describe('notifications logistiques : une seule fois par transition', () => {
  it('créée : deux déclenchements simultanés → un seul e-mail et un seul Telegram', async () => {
    await Promise.all([notifyOperationCreated('op1'), notifyOperationCreated('op1')])
    expect(h.email).toHaveBeenCalledTimes(1)
    expect(h.tgClient).toHaveBeenCalledTimes(1)
    await notifyOperationCreated('op1')
    expect(h.email).toHaveBeenCalledTimes(1)
  })

  it('terminée et échec : chacun une fois, indépendamment de « créée »', async () => {
    await notifyOperationCreated('op1')
    await notifyOperationCompleted('op1', 'EXCHANGE')
    await notifyOperationCompleted('op1', 'EXCHANGE')
    await notifyOperationFailed('op1')
    await notifyOperationFailed('op1')
    expect(h.email).toHaveBeenCalledTimes(3)
    expect(h.tgClient).toHaveBeenCalledTimes(2)
    expect(h.tgVendor).toHaveBeenCalledTimes(1)
    expect([...h.stamps.keys()].sort()).toEqual(['op1:completedNotifiedAt', 'op1:createdNotifiedAt', 'op1:failedNotifiedAt'])
  })

  it('étape 1 d’une réparation : aucun envoi, aucune réservation', async () => {
    await notifyOperationCompleted('op1', 'REPAIR_PICKUP')
    expect(h.email).not.toHaveBeenCalled()
    expect(h.stamps.size).toBe(0)
  })
})
