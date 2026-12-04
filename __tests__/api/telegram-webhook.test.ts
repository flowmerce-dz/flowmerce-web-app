import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { secrets, handle, configured } = vi.hoisted(() => ({
  secrets:    { vendor: 'v'.repeat(43), customer: 'c'.repeat(43) } as Record<string, string>,
  handle:     vi.fn(),
  configured: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telegram/client', () => ({
  isTelegramBot:        (v: string) => v === 'vendor' || v === 'customer',
  isTelegramConfigured: configured,
  telegramBotConfig:    (bot: string) => ({ secret: secrets[bot] }),
}))
vi.mock('@/lib/telegram/webhook', () => ({ handleTelegramUpdate: handle }))

import { POST } from '@/app/api/telegram/[bot]/webhook/route'

function req(body: string, secret?: string) {
  return new NextRequest('https://app.flowmerce.dz/api/telegram/vendor/webhook', {
    method:  'POST',
    body,
    headers: secret ? { 'x-telegram-bot-api-secret-token': secret } : {},
  })
}

const ctx = (bot: string) => ({ params: Promise.resolve({ bot }) })

const update = JSON.stringify({ update_id: 1, message: { chat: { id: 1, type: 'private' }, text: '/stop' } })

beforeEach(() => {
  vi.clearAllMocks()
  configured.mockReturnValue(true)
  handle.mockResolvedValue(undefined)
})

describe('POST /api/telegram/[bot]/webhook', () => {
  it('bot inconnu ou non configuré : 404', async () => {
    expect((await POST(req(update, secrets.vendor), ctx('admin'))).status).toBe(404)
    configured.mockReturnValue(false)
    expect((await POST(req(update, secrets.vendor), ctx('vendor'))).status).toBe(404)
    expect(handle).not.toHaveBeenCalled()
  })

  it('sans secret, mauvais secret, ou secret de L’AUTRE bot : 401, rien n’est traité', async () => {
    expect((await POST(req(update), ctx('vendor'))).status).toBe(401)
    expect((await POST(req(update, 'x'.repeat(43)), ctx('vendor'))).status).toBe(401)
    expect((await POST(req(update, secrets.customer), ctx('vendor'))).status).toBe(401)
    expect((await POST(req(update, secrets.vendor), ctx('customer'))).status).toBe(401)
    expect(handle).not.toHaveBeenCalled()
  })

  it('bon secret : mise à jour traitée par le bon bot, 200', async () => {
    const res = await POST(req(update, secrets.customer), ctx('customer'))
    expect(res.status).toBe(200)
    expect(handle).toHaveBeenCalledWith('customer', JSON.parse(update))
  })

  it('erreur interne ou corps illisible : 200 quand même (Telegram renverrait en boucle)', async () => {
    handle.mockRejectedValue(new Error('db down'))
    expect((await POST(req(update, secrets.vendor), ctx('vendor'))).status).toBe(200)
    expect((await POST(req('{pas du json', secrets.vendor), ctx('vendor'))).status).toBe(200)
  })
})
