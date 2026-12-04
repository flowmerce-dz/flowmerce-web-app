import { describe, it, expect, beforeEach, vi } from 'vitest'

const { mockPrisma, mockEnv, mockSendEmail } = vi.hoisted(() => ({
  mockSendEmail: vi.fn(),
  mockEnv: {
    TELEGRAM_VENDOR_BOT_TOKEN:        '1:x',
    TELEGRAM_VENDOR_BOT_USERNAME:     'FlowmerceMerchantBot',
    TELEGRAM_VENDOR_WEBHOOK_SECRET:   's'.repeat(43),
    TELEGRAM_CUSTOMER_BOT_TOKEN:      '2:y',
    TELEGRAM_CUSTOMER_BOT_USERNAME:   'FlowmerceRetoursBot',
    TELEGRAM_CUSTOMER_WEBHOOK_SECRET: 'c'.repeat(43),
    NEXT_PUBLIC_BASE_URL:    'https://app.flowmerce.dz',
  } as Record<string, unknown>,
  mockPrisma: {
    telegramLinkToken: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    telegramLink:      { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    vendor:            { findUnique: vi.fn() },
    user:              { findUnique: vi.fn() },
    claim:             { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: mockSendEmail,
}))

import type { TelegramLink } from '@prisma/client'
import { hashToken } from '@/lib/telegram/crypto'
import {
  consumeLinkToken,
  createClaimLinkUrl,
  createVendorLinkUrl,
  customerRecipients,
  revokeChat,
  revokeVendorLink,
  sendLinkAlertEmail,
} from '@/lib/telegram/links'

const RAW = `fmg_${'A'.repeat(43)}`
const chat = { chatId: '555', telegramName: '@ahmed' }
const future = () => new Date(Date.now() + 60_000)

function token(over: Record<string, unknown> = {}) {
  return {
    id: 'tok-1', tokenHash: hashToken(RAW), role: 'CUSTOMER', userId: null, vendorId: null,
    claimId: 'claim-1', expiresAt: future(), usedAt: null, ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.telegramLinkToken.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.telegramLink.findFirst.mockResolvedValue(null)
  mockPrisma.telegramLink.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'link-1', ...data }))
})

describe('jetons du lien « Démarrer »', () => {
  it('créé haché, 30 minutes, lien t.me sans donnée personnelle', async () => {
    const url = await createClaimLinkUrl('claim-1')
    expect(url).toMatch(/^https:\/\/t\.me\/FlowmerceRetoursBot\?start=fmg_[A-Za-z0-9_-]{43}$/)
    const data = mockPrisma.telegramLinkToken.create.mock.calls[0][0].data
    expect(data.tokenHash).toBe(hashToken(url!.split('start=')[1]))
    expect(data).toEqual(expect.objectContaining({ role: 'CUSTOMER', claimId: 'claim-1', userId: null, vendorId: null }))
    const ttl = data.expiresAt.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(29 * 60_000)
    expect(ttl).toBeLessThanOrEqual(30 * 60_000)
  })

  it('jeton vendeur : utilisateur et boutique, aucune réclamation, lien du bot marchand', async () => {
    expect(await createVendorLinkUrl('user-1', 'vendor-1')).toMatch(/^https:\/\/t\.me\/FlowmerceMerchantBot\?start=/)
    expect(mockPrisma.telegramLinkToken.create.mock.calls[0][0].data).toMatchObject({
      role: 'VENDOR', userId: 'user-1', vendorId: 'vendor-1', claimId: null,
    })
  })

  it('bot client non configuré → aucun jeton client (le bot marchand n’y supplée pas)', async () => {
    const saved = mockEnv.TELEGRAM_CUSTOMER_BOT_TOKEN
    delete mockEnv.TELEGRAM_CUSTOMER_BOT_TOKEN
    expect(await createClaimLinkUrl('claim-1')).toBeNull()
    expect(mockPrisma.telegramLinkToken.create).not.toHaveBeenCalled()
    mockEnv.TELEGRAM_CUSTOMER_BOT_TOKEN = saved
  })
})

describe('consumeLinkToken', () => {
  it('format inattendu : refusé sans lecture en base', async () => {
    expect(await consumeLinkToken('customer', '0555123456', chat)).toEqual({ ok: false, code: 'invalid_link' })
    expect(mockPrisma.telegramLinkToken.findUnique).not.toHaveBeenCalled()
  })

  it.each([
    ['inconnu', null],
    ['déjà utilisé', token({ usedAt: new Date() })],
    ['expiré', token({ expiresAt: new Date(Date.now() - 1) })],
  ])('jeton %s : refusé', async (_label, row) => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(row)
    expect(await consumeLinkToken('customer', RAW, chat)).toEqual({ ok: false, code: 'invalid_link' })
    expect(mockPrisma.telegramLink.create).not.toHaveBeenCalled()
  })

  it('deux « Démarrer » simultanés : un seul relie', async () => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(token())
    mockPrisma.telegramLinkToken.updateMany.mockResolvedValue({ count: 0 })
    expect(await consumeLinkToken('customer', RAW, chat)).toEqual({ ok: false, code: 'invalid_link' })
    expect(mockPrisma.telegramLink.create).not.toHaveBeenCalled()
  })

  it('jeton client : liaison limitée à la réclamation du jeton, identité tirée de Telegram', async () => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(token())
    const res = await consumeLinkToken('customer', RAW, chat)
    expect(res).toMatchObject({ ok: true, created: true })
    expect(mockPrisma.telegramLink.create.mock.calls[0][0].data).toMatchObject({
      chatId: '555', role: 'CUSTOMER', claimId: 'claim-1', userId: null, vendorId: null, telegramName: '@ahmed',
    })
  })

  it('jeton client sans réclamation : refusé', async () => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(token({ claimId: null }))
    expect(await consumeLinkToken('customer', RAW, chat)).toEqual({ ok: false, code: 'invalid_link' })
    expect(mockPrisma.telegramLink.create).not.toHaveBeenCalled()
  })

  it('jeton vendeur : accepté si l’utilisateur possède toujours la boutique', async () => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(
      token({ role: 'VENDOR', userId: 'user-1', vendorId: 'vendor-1', claimId: null }),
    )
    mockPrisma.vendor.findUnique.mockResolvedValue({ userId: 'user-1' })
    expect(await consumeLinkToken('vendor', RAW, chat)).toMatchObject({
      ok: true, created: true, link: { role: 'VENDOR', userId: 'user-1', vendorId: 'vendor-1' },
    })
  })

  it('jeton vendeur : refusé si l’utilisateur ne possède plus la boutique', async () => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(
      token({ role: 'VENDOR', userId: 'user-1', vendorId: 'vendor-1', claimId: null }),
    )
    mockPrisma.vendor.findUnique.mockResolvedValue({ userId: 'user-2' })
    expect(await consumeLinkToken('vendor', RAW, chat)).toEqual({ ok: false, code: 'invalid_link' })
    expect(mockPrisma.telegramLink.create).not.toHaveBeenCalled()
  })

  it('jeton présenté au mauvais bot : refusé SANS être consommé', async () => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(token())
    expect(await consumeLinkToken('vendor', RAW, chat)).toEqual({ ok: false, code: 'invalid_link' })
    expect(mockPrisma.telegramLinkToken.updateMany).not.toHaveBeenCalled()
    expect(mockPrisma.telegramLink.create).not.toHaveBeenCalled()

    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(
      token({ role: 'VENDOR', userId: 'user-1', vendorId: 'vendor-1', claimId: null }),
    )
    expect(await consumeLinkToken('customer', RAW, chat)).toEqual({ ok: false, code: 'invalid_link' })
    expect(mockPrisma.telegramLinkToken.updateMany).not.toHaveBeenCalled()
  })

  it('même conversation et même périmètre déjà reliés : rafraîchi, pas dupliqué', async () => {
    mockPrisma.telegramLinkToken.findUnique.mockResolvedValue(token())
    mockPrisma.telegramLink.findFirst.mockResolvedValue({ id: 'link-old' })
    mockPrisma.telegramLink.update.mockResolvedValue({ id: 'link-old' })
    expect(await consumeLinkToken('customer', RAW, chat)).toMatchObject({ ok: true, created: false })
    expect(mockPrisma.telegramLink.create).not.toHaveBeenCalled()
  })
})

describe('destinataires et révocation', () => {
  it('décision client : liaisons de CETTE réclamation seulement, actives et récentes ; une par conversation', async () => {
    mockPrisma.telegramLink.findMany.mockResolvedValue([
      { id: 'l1', chatId: '1' }, { id: 'l2', chatId: '1' }, { id: 'l3', chatId: '2' },
    ])
    const links = await customerRecipients({ id: 'claim-1' })

    expect(links.map((l) => l.id)).toEqual(['l1', 'l3'])
    const where = mockPrisma.telegramLink.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ role: 'CUSTOMER', claimId: 'claim-1', revokedAt: null })
    expect(where.lastActiveAt.gte).toBeInstanceOf(Date)
    expect(where.OR).toBeUndefined()
  })

  it('/stop ou bot bloqué : seules les liaisons du rôle de CE bot sont désactivées', async () => {
    mockPrisma.telegramLink.updateMany.mockResolvedValue({ count: 1 })
    await revokeChat('customer', '555')
    expect(mockPrisma.telegramLink.updateMany.mock.calls[0][0].where).toEqual({ chatId: '555', role: 'CUSTOMER', revokedAt: null })
    await revokeChat('vendor', '555')
    expect(mockPrisma.telegramLink.updateMany.mock.calls[1][0].where).toEqual({ chatId: '555', role: 'VENDOR', revokedAt: null })
  })

  it('un vendeur ne peut révoquer qu’une liaison de sa propre boutique', async () => {
    mockPrisma.telegramLink.updateMany.mockResolvedValue({ count: 0 })
    expect(await revokeVendorLink('vendor-1', 'link-of-another-shop')).toBe(false)
    expect(mockPrisma.telegramLink.updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'link-of-another-shop', role: 'VENDOR', vendorId: 'vendor-1', revokedAt: null,
    })
  })
})

describe('e-mail d’alerte de nouvelle liaison', () => {
  const link = (over: Partial<TelegramLink>): TelegramLink => ({
    id: 'link-1', chatId: '555', role: 'CUSTOMER', userId: null, vendorId: null, claimId: 'claim-1',
    telegramName: '@ahmed', lastActiveAt: new Date(), revokedAt: null, createdAt: new Date(),
    language: null, pausedUntil: null, dailySummary: true, lastSummaryOn: null, ...over,
  })

  it('vendeur : adresse du compte, lien vers la page Notifications', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ email: 'Shop@Example.com' })
    await sendLinkAlertEmail(link({ role: 'VENDOR', userId: 'user-1', vendorId: 'vendor-1', claimId: null }))
    const mail = mockSendEmail.mock.calls[0][0]
    expect(mail.to).toBe('shop@example.com')
    expect(mail.text).toContain('https://app.flowmerce.dz/dashboard/notifications')
  })

  it('client : aucun e-mail (il ne reçoit que la décision de sa réclamation)', async () => {
    mockPrisma.claim.findUnique.mockResolvedValue({ customerEmail: 'client@mail.com' })
    await sendLinkAlertEmail(link({}))
    expect(mockSendEmail).not.toHaveBeenCalled()
    expect(mockPrisma.claim.findUnique).not.toHaveBeenCalled()
  })

  it('adresse inutilisable : aucun envoi ; échec d’envoi : ne lève jamais', async () => {
    const vendorLink = link({ role: 'VENDOR', userId: 'user-1', vendorId: 'vendor-1', claimId: null })
    mockPrisma.user.findUnique.mockResolvedValue({ email: 'pas-une-adresse' })
    await sendLinkAlertEmail(vendorLink)
    expect(mockSendEmail).not.toHaveBeenCalled()

    mockPrisma.user.findUnique.mockResolvedValue({ email: 'shop@example.com' })
    mockSendEmail.mockRejectedValueOnce(new Error('smtp down'))
    await expect(sendLinkAlertEmail(vendorLink)).resolves.toBeUndefined()
  })
})
