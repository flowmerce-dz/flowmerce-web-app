import { describe, it, expect, beforeEach, vi } from 'vitest'

const m = vi.hoisted(() => ({
  prisma: {
    telegramLink:         { findMany: vi.fn(), updateMany: vi.fn() },
    vendor:               { findUnique: vi.fn() },
    claim:                { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    claimNotificationLog: { updateMany: vi.fn() },
  },
  send:      vi.fn(),
  edit:      vi.fn(),
  answer:    vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.dz', TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telegram/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/telegram/client')>()),
  sendTelegramMessage:  m.send,
  editTelegramMessage:  m.edit,
  answerCallbackQuery:  m.answer,
}))

import { handleCallbackQuery, handleVendorSearch } from '@/lib/telegram/menu'
import { hashToken } from '@/lib/telegram/crypto'
import type { TelegramBot } from '@/lib/telegram/client'

const now = new Date()
function link(over: Record<string, unknown>) {
  return {
    id: 'l1', chatId: '555', role: 'CUSTOMER', userId: null, vendorId: null,
    claimId: null, telegramName: null, lastActiveAt: now, revokedAt: null, createdAt: now,
    language: null, pausedUntil: null, dailySummary: true, lastSummaryOn: null, ...over,
  }
}
const vendorLink   = link({ id: 'lv', role: 'VENDOR', userId: 'u1', vendorId: 'vendor-1' })
const claimLink    = link({ id: 'lc', claimId: 'claim-mine' })

function press(data: string, language_code = 'fr', bot: TelegramBot = 'vendor') {
  return handleCallbackQuery(bot, {
    id: 'cb', from: { id: 555, language_code }, data,
    message: { message_id: 42, chat: { id: 555, type: 'private' } },
  })
}
const edited = () => m.edit.mock.calls[0][0] as { text: string; keyboard: { text: string; callback?: string; url?: string }[][] }

beforeEach(() => {
  vi.clearAllMocks()
  m.edit.mockResolvedValue({ ok: true, messageId: '42' })
  m.send.mockResolvedValue({ ok: true, messageId: '43' })
  m.prisma.vendor.findUnique.mockResolvedValue({ companyName: 'Boutique X' })
  m.prisma.claim.count.mockResolvedValue(0)
  m.prisma.claim.findMany.mockResolvedValue([])
})

describe('menu du bot — chaque appui est revérifié côté serveur', () => {
  it('conversation sans liaison active : aucun écran, bulle « indisponible »', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([])
    await press('vp:0')
    expect(m.edit).not.toHaveBeenCalled()
    expect(m.answer).toHaveBeenCalledWith('vendor', 'cb', 'Cette réclamation n’est pas disponible.')
  })

  it('liaisons relues ACTIVES uniquement, pour CETTE conversation et le rôle de CE bot', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([vendorLink])
    await press('h')
    expect(m.prisma.telegramLink.findMany.mock.calls[0][0].where).toEqual({ chatId: '555', role: 'VENDOR', revokedAt: null })
    expect(m.edit.mock.calls[0][0]).toMatchObject({ bot: 'vendor' })

    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    await press('h', 'fr', 'customer')
    expect(m.prisma.telegramLink.findMany.mock.calls[1][0].where).toEqual({ chatId: '555', role: 'CUSTOMER', revokedAt: null })
    expect(m.edit.mock.calls[1][0]).toMatchObject({ bot: 'customer' })
  })

  it('client : une réclamation hors de ses liaisons n’est jamais affichée (bouton fabriqué)', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    await press('cd:claim-of-someone-else:0', 'fr', 'customer')
    expect(m.prisma.claim.findUnique).not.toHaveBeenCalled()
    expect(edited().text).toBe('Cette réclamation n’est pas disponible.')
  })

  it('client : fiche de suivi de SA réclamation, étapes et décision dans sa langue', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    m.prisma.claim.findUnique.mockResolvedValue({
      orderId: 'CMD-1', productName: 'Casque', status: 'APPROVED', aiDecision: 'Exchange', type: 'EXCHANGE',
      createdAt: new Date('2026-12-02T10:00:00Z'), mlInput: { Return_Reason: 'Produit défectueux' }, description: '',
      prediction: null, vendor: { companyName: 'Boutique X' },
      decisionEvents: [{ createdAt: new Date('2026-12-03T10:00:00Z'), newStatus: 'APPROVED' }],
      deliveryOperations: [],
    })
    await press('cd:claim-mine:0', 'en', 'customer')
    const { text } = edited()
    expect(text).toContain('<b>CMD-1</b>')
    expect(text).not.toContain('#CMD-1')
    expect(text).toContain('Defective product')
    expect(text).toContain('✅ Received · 02/12')
    expect(text).toContain('✅ Decision · 03/12')
    expect(text).toContain('Exchange approved')
    expect(text).not.toContain('Delivery')
  })

  it('client : opération logistique créée → statut et n° de suivi du nouveau colis', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    m.prisma.claim.findUnique.mockResolvedValue({
      orderId: 'CMD-1', productName: 'Casque', status: 'APPROVED', aiDecision: 'Exchange', type: 'EXCHANGE',
      createdAt: new Date('2026-12-02T10:00:00Z'), mlInput: null, description: '',
      prediction: null, vendor: { companyName: 'Boutique X' },
      decisionEvents: [{ createdAt: new Date('2026-12-03T10:00:00Z'), newStatus: 'APPROVED' }],
      deliveryOperations: [{
        type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'IN_PROGRESS',
        parcels: [{ role: 'RETURN', trackingNumber: 'RET-9' }, { role: 'NEW', trackingNumber: 'NEW-9' }],
      }],
    })
    await press('cd:claim-mine:0', 'fr', 'customer')
    const { text } = edited()
    expect(text).toContain('Livraison : En cours')
    expect(text).toContain('<code>NEW-9</code>')
  })

  it('client : création échouée chez le transporteur → rien d’affiché (interne au marchand)', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    m.prisma.claim.findUnique.mockResolvedValue({
      orderId: 'CMD-1', productName: 'Casque', status: 'APPROVED', aiDecision: 'Refund', type: 'REFUND',
      createdAt: new Date('2026-12-02T10:00:00Z'), mlInput: null, description: '',
      prediction: null, vendor: { companyName: 'Boutique X' }, decisionEvents: [],
      deliveryOperations: [{ type: 'REFUND', requestStatus: 'FAILED', logisticStatus: null, parcels: [] }],
    })
    await press('cd:claim-mine:0', 'fr', 'customer')
    expect(edited().text).not.toContain('Livraison')
  })

  describe('client : « message de la boutique » sur la fiche', () => {
    const INTERNAL = 'Client connu pour abus, ne pas lui dire.'
    const T0 = '2026-12-03T10:00:00.000Z'
    const T1 = '2026-12-04T10:00:00.000Z'
    async function detail(prediction: unknown) {
      m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
      m.prisma.claim.findUnique.mockResolvedValue({
        orderId: 'CMD-1', productName: 'Casque', status: 'APPROVED', aiDecision: 'Repair', type: 'EXCHANGE',
        createdAt: new Date('2026-12-02T10:00:00Z'), mlInput: {}, description: '',
        prediction, vendor: { companyName: 'Boutique X' },
        decisionEvents: [{ createdAt: new Date(T0), newStatus: 'APPROVED' }],
        deliveryOperations: [],
      })
      await press('cd:claim-mine:0', 'fr', 'customer')
      return edited().text
    }

    it('motif d’une correction (note interne) : jamais affiché', async () => {
      const text = await detail({ override: { resolution: 'Repair', mlDecision: 'Exchange', note: INTERNAL, at: T1, by: 'u1' } })
      expect(text).not.toContain(INTERNAL)
      expect(text).not.toContain('Message de la boutique')
    })

    it('commentaire de la décision : affiché, sans changement de la recommandation', async () => {
      const text = await detail({ vendorNote: 'Merci de votre patience', vendorNoteAt: T0 })
      expect(text).toContain('💬 Message de la boutique :')
      expect(text).toContain('« Merci de votre patience »')
    })

    it('commentaire de la décision : affiché, avec changement de la recommandation', async () => {
      const text = await detail({
        override:   { resolution: 'Repair', mlDecision: 'Exchange', note: 'Réparation plutôt', at: T0, by: 'u1' },
        vendorNote: 'Réparation plutôt', vendorNoteAt: T0,
      })
      expect(text).toContain('« Réparation plutôt »')
    })

    it('commentaire suivi d’une correction : masqué, motif interne jamais affiché', async () => {
      const text = await detail({
        override:   { resolution: 'Repair', mlDecision: 'Exchange', note: INTERNAL, at: T1, by: 'u1' },
        vendorNote: 'Échange accordé', vendorNoteAt: T0,
      })
      expect(text).not.toContain('Échange accordé')
      expect(text).not.toContain(INTERNAL)
      expect(text).not.toContain('Message de la boutique')
    })

    it('donnée mal formée : fiche affichée, sans message', async () => {
      const text = await detail({ vendorNote: 42, override: 'Repair' })
      expect(text).toContain('<b>CMD-1</b>')
      expect(text).not.toContain('Message de la boutique')
    })
  })

  it('vendeur : la fiche est cherchée DANS sa boutique, hors refus d’office', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([vendorLink])
    m.prisma.claim.findFirst.mockResolvedValue(null)
    await press('vd:claim-other-shop:0')
    expect(m.prisma.claim.findFirst.mock.calls[0][0].where).toEqual({
      id: 'claim-other-shop', vendorId: 'vendor-1', policyRejected: false,
    })
    expect(edited().text).toBe('Cette réclamation n’est pas disponible.')
  })

  it('un client sans liaison vendeur n’accède à aucun écran vendeur', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    for (const data of ['vp:0', 'vs:w', 'vg', 'vz:1h', 'vm']) await press(data, 'fr', 'customer')
    expect(m.edit).not.toHaveBeenCalled()
    expect(m.prisma.telegramLink.updateMany).not.toHaveBeenCalled()
  })

  it('code trop long ou d’une autre conversation que privée : ignoré', async () => {
    await handleCallbackQuery('vendor', { id: 'cb', from: { id: 1 }, data: 'x'.repeat(65), message: { message_id: 1, chat: { id: 1, type: 'private' } } })
    await handleCallbackQuery('vendor', { id: 'cb', from: { id: 1 }, data: 'h', message: { message_id: 1, chat: { id: -100, type: 'group' } } })
    expect(m.prisma.telegramLink.findMany).not.toHaveBeenCalled()
    expect(m.answer).toHaveBeenCalledTimes(2)
  })

  it('« Menu » d’une notification : notification marquée ouverte, menu dans un NOUVEAU message', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([vendorLink])
    await press('m')
    expect(m.prisma.claimNotificationLog.updateMany).toHaveBeenCalledWith({
      where: { channel: 'TELEGRAM', recipient: 'VENDOR', telegramChatHash: hashToken('tg:555'), providerMessageId: '42', openedAt: null },
      data:  { openedAt: expect.any(Date) },
    })
    expect(m.send).toHaveBeenCalledTimes(1)
    expect(m.send.mock.calls[0][0]).toMatchObject({ bot: 'vendor', chatId: '555' })
    expect(m.edit).not.toHaveBeenCalled()
  })

  it('langue : celle de l’application Telegram, puis le choix 🌐', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([vendorLink])
    await press('h', 'ar')
    expect(edited().text).toContain('قائمة Flowmerce')

    m.edit.mockClear()
    m.prisma.telegramLink.findMany.mockResolvedValue([{ ...vendorLink, language: 'en' }])
    await press('h', 'ar')
    expect(edited().text).toContain('Flowmerce menu')
  })

  it('langue choisie 🌐 : enregistrée sur les liaisons de CE bot seulement', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    await press('lg:en', 'fr', 'customer')
    expect(m.prisma.telegramLink.updateMany.mock.calls[0][0]).toEqual({
      where: { chatId: '555', role: 'CUSTOMER', revokedAt: null },
      data:  { language: 'en' },
    })
  })

  it('pause « jusqu’à demain 8 h » : liaisons vendeur de la conversation, 8 h heure d’Alger', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([vendorLink])
    await press('vz:tm')
    const call = m.prisma.telegramLink.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({ chatId: '555', role: 'VENDOR', revokedAt: null })
    const until = call.data.pausedUntil as Date
    expect(until.getUTCHours()).toBe(7) // 8 h à Alger = 7 h UTC
    expect(until.getTime()).toBeGreaterThan(Date.now())
  })

  it('en attente : les plus anciennes d’abord, boutique de la conversation, hors refus d’office', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([vendorLink])
    m.prisma.claim.count.mockResolvedValue(7)
    m.prisma.claim.findMany.mockResolvedValue([
      { id: 'c1', orderId: 'CMD-1', customerName: 'Ahmed Benali', createdAt: new Date(Date.now() - 3 * 86_400_000), aiDecision: 'Exchange' },
    ])
    await press('vp:0')
    const q = m.prisma.claim.findMany.mock.calls[0][0]
    expect(q.where).toEqual({ vendorId: 'vendor-1', policyRejected: false, status: { in: ['PENDING', 'IN_PROGRESS'] } })
    expect(q.orderBy).toEqual({ createdAt: 'asc' })
    const { text, keyboard } = edited()
    expect(text).toContain('À traiter : <b>7</b>')
    expect(keyboard[0][0]).toEqual({ text: '#CMD-1 · Ahmed · 3 j · Échange', callback: 'vd:c1:0' })
    expect(keyboard.flat().some((b) => b.text === 'Page 1/2')).toBe(true)
  })
})

describe('recherche par numéro de commande', () => {
  it('cherche uniquement dans la boutique liée, sans distinction de casse, « # » retiré', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([vendorLink])
    m.prisma.claim.findFirst.mockResolvedValue(null)
    expect(await handleVendorSearch('555', ' #cmd-10482 ', 'fr')).toBe(true)
    expect(m.prisma.claim.findFirst.mock.calls[0][0].where).toEqual({
      vendorId: 'vendor-1', policyRejected: false, orderId: { equals: 'cmd-10482', mode: 'insensitive' },
    })
    expect(m.prisma.telegramLink.findMany.mock.calls[0][0].where).toMatchObject({ role: 'VENDOR' })
    expect(m.send.mock.calls[0][0]).toMatchObject({ bot: 'vendor' })
    expect(m.send.mock.calls[0][0].text).toContain('Aucune réclamation trouvée')
  })

  it('pas de liaison vendeur : pas de recherche', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([claimLink])
    expect(await handleVendorSearch('555', 'CMD-1', 'fr')).toBe(false)
    expect(m.prisma.claim.findFirst).not.toHaveBeenCalled()
  })
})
