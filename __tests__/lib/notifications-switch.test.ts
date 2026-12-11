// Coupure des envois au client final (lib/notifications-switch.ts).
//
// Les trois canaux sont entièrement configurés ici : seul l'interrupteur
// décide. Les envois au marchand et à l'équipe ne doivent jamais en dépendre.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const { mockLog, sendMail, mockEnv, logNotification, mockPrisma } = vi.hoisted(() => ({
  mockLog:         { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  sendMail:        vi.fn(),
  logNotification: vi.fn(),
  mockPrisma:      { vendor: { findUnique: vi.fn() } },
  mockEnv: {
    WHATSAPP_PHONE_NUMBER_ID:         '1481661498359966',
    WHATSAPP_ACCESS_TOKEN:            'whatsapp-token',
    TELEGRAM_VENDOR_BOT_TOKEN:        '123456:SECRET-BOT-TOKEN-abcdefghijklmnopqrstuv',
    TELEGRAM_VENDOR_BOT_USERNAME:     'FlowmerceMerchantBot',
    TELEGRAM_VENDOR_WEBHOOK_SECRET:   's'.repeat(43),
    TELEGRAM_CUSTOMER_BOT_TOKEN:      '654321:CUSTOMER-BOT-TOKEN-abcdefghijklmnopq',
    TELEGRAM_CUSTOMER_BOT_USERNAME:   'FlowmerceRetoursBot',
    TELEGRAM_CUSTOMER_WEBHOOK_SECRET: 'c'.repeat(43),
  } as Record<string, unknown>,
}))

vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }))
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/services/notification-log', () => ({ logNotification }))
vi.mock('@/lib/telegram/notify', () => ({
  telegramNotifyCustomerDecision: vi.fn().mockResolvedValue(undefined),
  telegramNotifyCustomerStatus:   vi.fn().mockResolvedValue(undefined),
}))

import {
  customerNotificationsEnabled,
  notificationAllowed,
  NotificationsDisabledError,
} from '@/lib/notifications-switch'
import { sendEmail } from '@/lib/email'
import { sendWhatsAppTemplate } from '@/lib/whatsapp/client'
import { sendTelegramMessage } from '@/lib/telegram/client'
import { notifyCustomer, notifyVendorNewClaim } from '@/lib/services/notification'

const fetchMock = vi.fn()
const unset = undefined as unknown as string

/** Environnement de développement local, sans valeur explicite. */
function developmentDefaults() {
  vi.stubEnv('CUSTOMER_NOTIFICATIONS_ENABLED', unset)
  vi.stubEnv('VERCEL_ENV', unset)
  vi.stubEnv('NODE_ENV', 'development')
}

const email = (audience: 'customer' | 'vendor' | 'team') =>
  sendEmail({ to: 'x@example.com', subject: 'S', html: '<p>x</p>', audience })

const whatsapp = (audience: 'customer' | 'vendor') =>
  sendWhatsAppTemplate({ to: '0555123456', template: 't', language: 'fr', bodyParams: ['a'], audience })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('SMTP_HOST', 'smtp.test')
  vi.stubEnv('SMTP_PORT', '465')
  vi.stubEnv('SMTP_USER', 'user')
  vi.stubEnv('SMTP_PASS', 'pass')
  vi.stubEnv('MAIL_FROM', 'Flowmerce <test@flowmerce.test>')
  sendMail.mockResolvedValue({})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('CUSTOMER_NOTIFICATIONS_ENABLED', () => {
  it.each([
    // valeur,    VERCEL_ENV,   NODE_ENV,      envois au client final
    [undefined,   undefined,    'development', false],
    [undefined,   undefined,    'test',        false],
    [undefined,   undefined,    'production',  true],
    [undefined,   'preview',    'production',  false],
    [undefined,   'development','production',  false],
    [undefined,   'production', 'production',  true],
    ['',          undefined,    'production',  true],
    ['TRUE',      undefined,    'development', false],
    ['true',      undefined,    'development', true],
    ['true',      'preview',    'production',  true],
    ['false',     'production', 'production',  false],
    ['false',     undefined,    'production',  false],
  ])('valeur %j, VERCEL_ENV %j, NODE_ENV %j → %s', (value, vercelEnv, nodeEnv, enabled) => {
    vi.stubEnv('CUSTOMER_NOTIFICATIONS_ENABLED', value ?? unset)
    vi.stubEnv('VERCEL_ENV', vercelEnv ?? unset)
    vi.stubEnv('NODE_ENV', nodeEnv)
    expect(customerNotificationsEnabled()).toBe(enabled)
    expect(notificationAllowed('customer')).toBe(enabled)
  })

  it('marchand et équipe : toujours autorisés, même coupé explicitement', () => {
    vi.stubEnv('CUSTOMER_NOTIFICATIONS_ENABLED', 'false')
    expect(notificationAllowed('vendor')).toBe(true)
    expect(notificationAllowed('team')).toBe(true)
  })
})

describe('développement, valeur par défaut : rien au client final', () => {
  beforeEach(developmentDefaults)

  it('e-mail au client final : rien ne part, erreur explicite', async () => {
    await expect(email('customer')).rejects.toBeInstanceOf(NotificationsDisabledError)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('e-mail au marchand ou à l’équipe : part', async () => {
    await email('vendor')
    await email('team')
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  it('WhatsApp au client final : rien ne part', async () => {
    await expect(whatsapp('customer')).resolves.toEqual({ ok: false, error: 'notifications_disabled' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('WhatsApp au marchand : part', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'wamid.X' }] }), { status: 200 }))
    await expect(whatsapp('vendor')).resolves.toEqual({ ok: true, messageId: 'wamid.X' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('Telegram, bot client : rien ne part, la liaison n’est pas marquée bloquée', async () => {
    const res = await sendTelegramMessage({ bot: 'customer', chatId: '42', text: 'x' })
    expect(res).toEqual({ ok: false, error: 'notifications_disabled', blocked: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Telegram, bot marchand : part', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 }))
    const res = await sendTelegramMessage({ bot: 'vendor', chatId: '42', text: 'x' })
    expect(res.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('décision d’une réclamation : aucun envoi, journal « notifications_disabled »', async () => {
    await notifyCustomer({
      claimId:       'claim-1',
      customerName:  'Karim',
      customerEmail: 'karim@example.com',
      customerPhone: '0555123456',
      orderId:       'CMD-1',
      status:        'APPROVED',
      aiDecision:    'Exchange',
      claimType:     'EXCHANGE',
      note:          null,
    })

    expect(sendMail).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'EMAIL', recipient: 'CUSTOMER', ok: false, error: 'notifications_disabled',
    }))
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'WHATSAPP', recipient: 'CUSTOMER', ok: false, error: 'notifications_disabled',
    }))
  })

  it('nouvelle réclamation au marchand : le WhatsApp part', async () => {
    mockPrisma.vendor.findUnique.mockResolvedValue({ phone: '0661000000' })
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'wamid.V' }] }), { status: 200 }))

    await notifyVendorNewClaim({ claimId: 'claim-1', vendorId: 'v-1', orderId: 'CMD-1', customerName: 'Karim' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'WHATSAPP', recipient: 'VENDOR', ok: true,
    }))
  })
})

describe('envois au client final rétablis', () => {
  it('CUSTOMER_NOTIFICATIONS_ENABLED=true en développement : l’e-mail part', async () => {
    developmentDefaults()
    vi.stubEnv('CUSTOMER_NOTIFICATIONS_ENABLED', 'true')
    await email('customer')
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('production sans valeur : l’e-mail part', async () => {
    vi.stubEnv('CUSTOMER_NOTIFICATIONS_ENABLED', unset)
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NODE_ENV', 'production')
    await email('customer')
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
})
