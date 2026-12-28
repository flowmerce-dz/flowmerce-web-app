import { describe, it, expect, beforeEach, vi } from 'vitest'

const m = vi.hoisted(() => ({
  prisma: {
    claim:                { findUnique: vi.fn() },
    claimNotificationLog: { findFirst: vi.fn() },
    telegramLink:         { findMany: vi.fn() },
  },
  send:       vi.fn(),
  configured: vi.fn(),
  revokeChat: vi.fn(),
  touchLinks: vi.fn(),
  logNotif:   vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.dz' } }))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/services/notification-log', () => ({ logNotification: m.logNotif }))
vi.mock('@/lib/telegram/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/telegram/client')>()),
  isTelegramConfigured: m.configured,
  sendTelegramMessage:  m.send,
}))
vi.mock('@/lib/telegram/links', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/telegram/links')>()),
  revokeChat: m.revokeChat,
  touchLinks: m.touchLinks,
}))

import { telegramNotifyCustomerStatus, telegramWelcomeCustomer } from '@/lib/telegram/notify'
import { telegramChatHash } from '@/lib/telegram/links'

const link = { id: 'l1', chatId: '555', claimId: 'claim-1' }

function claim(over: Record<string, unknown> = {}) {
  return {
    id: 'claim-1', status: 'APPROVED', aiDecision: 'Exchange', customerName: 'Sara Benali', orderId: 'CMD-1',
    prediction: null, vendor: { companyName: 'Boutique X' }, ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  m.configured.mockReturnValue(true)
  m.send.mockResolvedValue({ ok: true, messageId: '9' })
  m.touchLinks.mockResolvedValue(undefined)
  m.prisma.claimNotificationLog.findFirst.mockResolvedValue(null)
})

describe('telegramWelcomeCustomer — le client rejoint le bot client', () => {
  it('réclamation déjà tranchée : décision envoyée par le bot client, journalisée', async () => {
    m.prisma.claim.findUnique.mockResolvedValue(claim({ prediction: { vendorNote: 'Merci de votre patience' } }))
    await telegramWelcomeCustomer(link)

    expect(m.send).toHaveBeenCalledTimes(1)
    const msg = m.send.mock.calls[0][0]
    expect(msg).toMatchObject({ bot: 'customer', chatId: '555' })
    expect(msg.text).toContain('Hello Sara,')
    expect(msg.text).toContain('Exchange approved')
    expect(msg.text).toContain('Merci de votre patience')
    expect(m.logNotif).toHaveBeenCalledWith(expect.objectContaining({
      claimId: 'claim-1', channel: 'TELEGRAM', kind: 'DECISION', recipient: 'CUSTOMER', ok: true,
    }))
  })

  describe('note jointe à la décision', () => {
    const INTERNAL = 'Client connu pour abus, ne pas lui dire.'
    const T0 = '2026-12-03T10:00:00.000Z'
    const T1 = '2026-12-04T10:00:00.000Z'
    async function welcomeText(prediction: unknown) {
      m.prisma.claim.findUnique.mockResolvedValue(claim({ aiDecision: 'Repair', prediction }))
      await telegramWelcomeCustomer(link)
      expect(m.send).toHaveBeenCalledTimes(1)
      return m.send.mock.calls[0][0].text as string
    }

    it('motif d’une correction (note interne) : jamais envoyé', async () => {
      const text = await welcomeText({ override: { resolution: 'Repair', mlDecision: 'Exchange', note: INTERNAL, at: T1, by: 'u1' } })
      expect(text).toContain('Repair approved')
      expect(text).not.toContain(INTERNAL)
    })

    it('commentaire de la décision : envoyé, avec changement de la recommandation', async () => {
      const text = await welcomeText({
        override:   { resolution: 'Repair', mlDecision: 'Exchange', note: 'Réparation plutôt', at: T0, by: 'u1' },
        vendorNote: 'Réparation plutôt', vendorNoteAt: T0,
      })
      expect(text).toContain('Réparation plutôt')
    })

    it('commentaire suivi d’une correction : ni le commentaire, ni le motif interne', async () => {
      const text = await welcomeText({
        override:   { resolution: 'Repair', mlDecision: 'Exchange', note: INTERNAL, at: T1, by: 'u1' },
        vendorNote: 'Échange accordé', vendorNoteAt: T0,
      })
      expect(text).toContain('Repair approved')
      expect(text).not.toContain('Échange accordé')
      expect(text).not.toContain(INTERNAL)
    })

    it('donnée mal formée : décision envoyée, sans note', async () => {
      const text = await welcomeText({ vendorNote: ['x'], override: { at: 'hier' } })
      expect(text).toContain('Repair approved')
      expect(m.logNotif).toHaveBeenCalledWith(expect.objectContaining({ kind: 'DECISION', ok: true }))
    })
  })

  it('refus (d’office ou du modèle) : annoncé comme tel', async () => {
    m.prisma.claim.findUnique.mockResolvedValue(claim({ status: 'REJECTED', aiDecision: 'Reject' }))
    await telegramWelcomeCustomer(link)
    expect(m.send.mock.calls[0][0].text).toContain('Claim not accepted')
  })

  it.each([
    ['PENDING', 'Being processed', 'En cours de traitement'],
    ['IN_PROGRESS', 'Under review by the shop', 'En cours d’examen par la boutique'],
  ])('réclamation %s : bienvenue avec le statut de la demande', async (status, en, fr) => {
    m.prisma.claim.findUnique.mockResolvedValue(claim({ status, aiDecision: 'Exchange' }))
    await telegramWelcomeCustomer(link)

    expect(m.send).toHaveBeenCalledTimes(1)
    const msg = m.send.mock.calls[0][0]
    expect(msg).toMatchObject({ bot: 'customer', chatId: '555' })
    expect(msg.text).toContain('Welcome!')
    expect(msg.text).toContain('Bienvenue !')
    expect(msg.text).toContain(`Status: ${en}`)
    expect(msg.text).toContain(`Statut : ${fr}`)
    // La recommandation du modèle n'est jamais annoncée avant la décision.
    expect(msg.text).not.toContain('Exchange')
    expect(msg.text).toContain('/stop')
    expect(m.logNotif).toHaveBeenCalledWith(expect.objectContaining({ kind: 'CLAIM_RECEIVED', recipient: 'CUSTOMER', ok: true }))
  })

  it('décision déjà reçue sur cette conversation : pas de doublon', async () => {
    m.prisma.claim.findUnique.mockResolvedValue(claim())
    m.prisma.claimNotificationLog.findFirst.mockResolvedValue({ id: 'log-1' })
    await telegramWelcomeCustomer(link)
    expect(m.prisma.claimNotificationLog.findFirst.mock.calls[0][0].where).toEqual({
      claimId: 'claim-1', channel: 'TELEGRAM', kind: 'DECISION', status: 'SENT', telegramChatHash: telegramChatHash('555'),
    })
    expect(m.send).not.toHaveBeenCalled()
  })

  it('bot client non configuré, ou liaison sans réclamation : rien, sans lecture en base', async () => {
    m.configured.mockReturnValue(false)
    await telegramWelcomeCustomer(link)
    m.configured.mockReturnValue(true)
    await telegramWelcomeCustomer({ ...link, claimId: null })
    expect(m.prisma.claim.findUnique).not.toHaveBeenCalled()
    expect(m.send).not.toHaveBeenCalled()
  })

  it('erreur en base : ne lève jamais', async () => {
    m.prisma.claim.findUnique.mockRejectedValue(new Error('db down'))
    await expect(telegramWelcomeCustomer(link)).resolves.toBeUndefined()
  })
})

describe('telegramNotifyCustomerStatus — le marchand passe la réclamation en cours', () => {
  it('conversations reliées à CETTE réclamation : « en cours d’examen », par le bot client', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([{ id: 'l1', chatId: '555' }])
    m.prisma.claim.findUnique.mockResolvedValue({ vendor: { companyName: 'Boutique X' } })
    await telegramNotifyCustomerStatus({ claimId: 'claim-1', customerName: 'Sara', orderId: 'CMD-1', status: 'IN_PROGRESS' })

    expect(m.prisma.telegramLink.findMany.mock.calls[0][0].where).toMatchObject({ role: 'CUSTOMER', claimId: 'claim-1' })
    const msg = m.send.mock.calls[0][0]
    expect(msg).toMatchObject({ bot: 'customer', chatId: '555' })
    expect(msg.text).toContain('has been updated')
    expect(msg.text).toContain('Under review by the shop')
    expect(msg.text).not.toContain('Welcome')
  })

  it('aucune conversation reliée : rien', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([])
    await telegramNotifyCustomerStatus({ claimId: 'claim-1', customerName: 'Sara', orderId: 'CMD-1', status: 'IN_PROGRESS' })
    expect(m.send).not.toHaveBeenCalled()
  })
})
