import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { mockEnv, handle, configured } = vi.hoisted(() => ({
  mockEnv:    { TELEGRAM_WEBHOOK_SECRET: 'w'.repeat(43) } as Record<string, unknown>,
  handle:     vi.fn(),
  configured: vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telegram/client', () => ({ isTelegramConfigured: configured }))
vi.mock('@/lib/telegram/webhook', () => ({ handleTelegramUpdate: handle }))

import { POST } from '@/app/api/telegram/webhook/route'

function req(body: string, secret?: string) {
  return new NextRequest('https://app.flowmerce.dz/api/telegram/webhook', {
    method:  'POST',
    body,
    headers: secret ? { 'x-telegram-bot-api-secret-token': secret } : {},
  })
}

const update = JSON.stringify({ update_id: 1, message: { chat: { id: 1, type: 'private' }, text: '/stop' } })

beforeEach(() => {
  vi.clearAllMocks()
  configured.mockReturnValue(true)
  handle.mockResolvedValue(undefined)
})

describe('POST /api/telegram/webhook', () => {
  it('Telegram non configuré : 404', async () => {
    configured.mockReturnValue(false)
    expect((await POST(req(update, mockEnv.TELEGRAM_WEBHOOK_SECRET as string))).status).toBe(404)
    expect(handle).not.toHaveBeenCalled()
  })

  it('sans secret ou avec un mauvais secret : 401, rien n’est traité', async () => {
    expect((await POST(req(update))).status).toBe(401)
    expect((await POST(req(update, 'x'.repeat(43)))).status).toBe(401)
    expect(handle).not.toHaveBeenCalled()
  })

  it('bon secret : mise à jour traitée, 200', async () => {
    const res = await POST(req(update, mockEnv.TELEGRAM_WEBHOOK_SECRET as string))
    expect(res.status).toBe(200)
    expect(handle).toHaveBeenCalledWith(JSON.parse(update))
  })

  it('erreur interne ou corps illisible : 200 quand même (Telegram renverrait en boucle)', async () => {
    handle.mockRejectedValue(new Error('db down'))
    expect((await POST(req(update, mockEnv.TELEGRAM_WEBHOOK_SECRET as string))).status).toBe(200)
    expect((await POST(req('{pas du json', mockEnv.TELEGRAM_WEBHOOK_SECRET as string))).status).toBe(200)
  })
})
