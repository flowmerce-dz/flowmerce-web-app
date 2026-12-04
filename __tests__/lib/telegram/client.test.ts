import { describe, it, expect, beforeEach, vi } from 'vitest'

const { mockEnv, mockLog } = vi.hoisted(() => ({
  mockEnv: {} as Record<string, unknown>,
  mockLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))

import { editTelegramMessage, isTelegramConfigured, sendTelegramMessage, telegramStartUrl } from '@/lib/telegram/client'

const TOKEN = '123456:SECRET-BOT-TOKEN-abcdefghijklmnopqrstuv'
const fetchMock = vi.fn()

function telegramReply(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body }
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(mockEnv, {
    TELEGRAM_BOT_TOKEN:      TOKEN,
    TELEGRAM_BOT_USERNAME:   'FlowmerceBot',
    TELEGRAM_WEBHOOK_SECRET: 's'.repeat(43),
  })
  vi.stubGlobal('fetch', fetchMock)
})

describe('client Telegram', () => {
  it('sans configuration complète : désactivé, aucun appel', async () => {
    delete mockEnv.TELEGRAM_WEBHOOK_SECRET
    expect(isTelegramConfigured()).toBe(false)
    const res = await sendTelegramMessage({ chatId: '1', text: 'x' })
    expect(res).toEqual({ ok: false, error: 'not_configured', blocked: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lien t.me avec le jeton en paramètre start', () => {
    expect(telegramStartUrl('fmg_abc')).toBe('https://t.me/FlowmerceBot?start=fmg_abc')
  })

  it('envoi : HTML, contenu protégé, aperçu désactivé, bouton public conservé', async () => {
    fetchMock.mockResolvedValue(telegramReply({ ok: true, result: { message_id: 42 } }))
    const res = await sendTelegramMessage({
      chatId: '777', text: '<b>Hi</b>', buttons: [{ text: 'Go', url: 'https://app.flowmerce.dz/x' }],
    })

    expect(res).toEqual({ ok: true, messageId: '42' })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body).toMatchObject({
      chat_id: '777', parse_mode: 'HTML', protect_content: true, link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[{ text: 'Go', url: 'https://app.flowmerce.dz/x' }]] },
    })
  })

  it('bouton vers localhost ou http:// retiré (Telegram rejetterait tout le message)', async () => {
    fetchMock.mockResolvedValue(telegramReply({ ok: true, result: { message_id: 1 } }))
    await sendTelegramMessage({
      chatId: '1', text: 'x',
      buttons: [{ text: 'a', url: 'http://localhost:3000/x' }, { text: 'b', url: 'http://example.com' }],
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('reply_markup')
  })

  it('403 (bot bloqué) → blocked, pour désactiver la liaison', async () => {
    fetchMock.mockResolvedValue(telegramReply({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 403))
    expect(await sendTelegramMessage({ chatId: '1', text: 'x' })).toEqual({ ok: false, error: 'telegram_403', blocked: true })
  })

  it('429 : erreur passagère, la liaison est conservée', async () => {
    fetchMock.mockResolvedValue(telegramReply({ ok: false, error_code: 429, description: 'Too Many Requests' }, 429))
    expect(await sendTelegramMessage({ chatId: '1', text: 'x' })).toMatchObject({ ok: false, blocked: false })
  })

  it('le jeton du bot n’apparaît dans aucun journal, même quand l’erreur réseau cite l’adresse', async () => {
    fetchMock.mockRejectedValue(new TypeError(`fetch failed for https://api.telegram.org/bot${TOKEN}/sendMessage`))
    const res = await sendTelegramMessage({ chatId: '1', text: 'x' })
    expect(res).toEqual({ ok: false, error: 'TypeError', blocked: false })
    const logged = JSON.stringify([mockLog.info.mock.calls, mockLog.warn.mock.calls, mockLog.error.mock.calls])
    expect(logged).not.toContain(TOKEN)
  })

  it('boutons d’action : plusieurs lignes, code de 64 octets au plus (au-delà, bouton retiré)', async () => {
    fetchMock.mockResolvedValue(telegramReply({ ok: true, result: { message_id: 1 } }))
    await sendTelegramMessage({
      chatId: '1', text: 'x',
      keyboard: [[{ text: 'A', callback: 'vp:0' }, { text: 'B', callback: 'x'.repeat(65) }], [{ text: 'C', callback: 'h' }]],
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reply_markup.inline_keyboard).toEqual([
      [{ text: 'A', callback_data: 'vp:0' }],
      [{ text: 'C', callback_data: 'h' }],
    ])
  })

  it('modification d’un message : « message is not modified » (double appui) n’est pas une erreur', async () => {
    fetchMock.mockResolvedValue(telegramReply({ ok: false, error_code: 400, description: 'Bad Request: message is not modified' }, 400))
    expect(await editTelegramMessage({ chatId: '1', messageId: 7, text: 'x' })).toEqual({ ok: true, messageId: '7' })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ chat_id: '1', message_id: 7, parse_mode: 'HTML' })
  })
})
