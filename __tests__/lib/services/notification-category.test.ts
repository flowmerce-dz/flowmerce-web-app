// E-mail de décision : mention « Catégorie déclarée : X, corrigée : Y » quand
// le marchand a corrigé la catégorie avant de décider — et seulement alors.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }))

vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: (...a: unknown[]) => sendEmail(...a),
}))
vi.mock('@/lib/whatsapp/client', () => ({
  isWhatsAppConfigured: () => false,
  sendWhatsAppTemplate: vi.fn(),
}))
vi.mock('@/lib/telegram/notify', () => ({
  telegramNotifyCustomerDecision: vi.fn(),
  telegramNotifyCustomerStatus:   vi.fn(),
}))
vi.mock('@/lib/services/notification-log', () => ({ logNotification: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
// notification.ts lit WHATSAPP_DECISION_LINK_ENABLED dans lib/env ; le lien
// WhatsApp (lib/customer-history) n'est pas en jeu ici.
vi.mock('@/lib/env', () => ({ env: {} }))
vi.mock('@/lib/customer-history', () => ({ createHistoryLink: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { notifyCustomer } from '@/lib/services/notification'

const base = {
  customerName:  'Karim Benali',
  customerEmail: 'karim@example.com',
  orderId:       'CMD-1',
  claimType:     'REFUND',
  note:          null,
}

const sentHtml = () => (sendEmail.mock.calls[0][0] as { html: string }).html

beforeEach(() => {
  vi.clearAllMocks()
  sendEmail.mockResolvedValue(undefined)
})

describe('e-mail de décision — catégorie corrigée', () => {
  it('acceptation : mention avec les libellés français', async () => {
    await notifyCustomer({
      ...base, status: 'APPROVED', aiDecision: 'Exchange',
      categoryCorrection: { declared: 'Clothing', corrected: 'Shoes' },
    })

    expect(sentHtml()).toContain('Catégorie déclarée : Vêtements, corrigée : Chaussures')
  })

  it('refus : même mention', async () => {
    await notifyCustomer({
      ...base, status: 'REJECTED', aiDecision: 'Reject',
      categoryCorrection: { declared: 'Clothing', corrected: 'Food' },
    })

    expect(sentHtml()).toContain('Catégorie déclarée : Vêtements, corrigée : Alimentation')
  })

  it('sans correction : aucune mention', async () => {
    await notifyCustomer({ ...base, status: 'APPROVED', aiDecision: 'Refund', categoryCorrection: null })

    expect(sentHtml()).not.toContain('corrigée')
  })

  it('suivi de statut (pas une décision) : aucune mention', async () => {
    await notifyCustomer({
      ...base, status: 'IN_PROGRESS', aiDecision: null,
      categoryCorrection: { declared: 'Clothing', corrected: 'Shoes' },
    })

    expect(sentHtml()).not.toContain('corrigée')
  })
})
