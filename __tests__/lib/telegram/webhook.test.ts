import { describe, it, expect, beforeEach, vi } from 'vitest'

const m = vi.hoisted(() => ({
  send:            vi.fn(),
  consume:         vi.fn(),
  revokeChat:      vi.fn(),
  alert:           vi.fn(),
  claimReceived:   vi.fn(),
  rateLimit:       vi.fn(),
  vendorFind:      vi.fn(),
  loadCtx:         vi.fn(),
  sendHome:        vi.fn(),
  search:          vi.fn(),
  callback:        vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: { vendor: { findUnique: m.vendorFind } } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: m.rateLimit }))
vi.mock('@/lib/telegram/client', () => ({ sendTelegramMessage: m.send, escapeTelegramHtml: (s: string) => s }))
vi.mock('@/lib/telegram/links', () => ({
  consumeLinkToken:   m.consume,
  revokeChat:         m.revokeChat,
  sendLinkAlertEmail: m.alert,
}))
vi.mock('@/lib/telegram/notify', () => ({ telegramSendClaimReceived: m.claimReceived }))
vi.mock('@/lib/telegram/menu', () => ({
  loadChatContext:     m.loadCtx,
  sendHome:            m.sendHome,
  handleVendorSearch:  m.search,
  handleCallbackQuery: m.callback,
}))

import { handleTelegramUpdate } from '@/lib/telegram/webhook'

const RAW = `fmg_${'A'.repeat(43)}`

function message(text: string, over: Record<string, unknown> = {}) {
  return {
    update_id: 1,
    message: { chat: { id: 555, type: 'private' }, from: { id: 555, username: 'ahmed' }, text, ...over },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  m.rateLimit.mockResolvedValue(true)
  m.send.mockResolvedValue({ ok: true, messageId: '1' })
  m.loadCtx.mockResolvedValue({ vendor: null, customer: [], links: [] })
  m.search.mockResolvedValue(false)
})

describe('handleTelegramUpdate', () => {
  it('/start <jeton> client (formulaire) : « réclamation reçue » et e-mail d’alerte', async () => {
    const link = { id: 'l1', chatId: '555', role: 'CUSTOMER', claimId: 'claim-1' }
    m.consume.mockResolvedValue({ ok: true, link, created: true })

    await handleTelegramUpdate(message(`/start ${RAW}`))

    expect(m.consume).toHaveBeenCalledWith(RAW, { chatId: '555', telegramName: '@ahmed' })
    expect(m.claimReceived).toHaveBeenCalledWith(link, 'claim-1')
    expect(m.alert).toHaveBeenCalledWith(link)
  })

  it('/start <jeton> vendeur : confirmation au nom de la boutique ; pas de nouvel e-mail si déjà relié', async () => {
    m.consume.mockResolvedValue({ ok: true, created: false, link: { id: 'l1', chatId: '555', role: 'VENDOR', vendorId: 'v1' } })
    m.vendorFind.mockResolvedValue({ companyName: 'Boutique X' })

    await handleTelegramUpdate(message(`/start ${RAW}`))

    expect(m.send.mock.calls[0][0].text).toContain('Boutique X')
    expect(m.alert).not.toHaveBeenCalled()
  })

  it('/start <jeton invalide> : message « lien invalide », rien n’est relié', async () => {
    m.consume.mockResolvedValue({ ok: false, code: 'invalid_link' })
    await handleTelegramUpdate(message('/start 0555123456'))
    expect(m.send.mock.calls[0][0].text).toContain('This link is invalid or has expired')
    expect(m.alert).not.toHaveBeenCalled()
  })

  it('/start seul : accueil, aucune liaison tentée', async () => {
    await handleTelegramUpdate(message('/start'))
    expect(m.consume).not.toHaveBeenCalled()
    expect(m.send.mock.calls[0][0].text).toContain('Flowmerce sends return claim notifications here')
  })

  it('/stop : toutes les liaisons de la conversation désactivées', async () => {
    await handleTelegramUpdate(message('/stop'))
    expect(m.revokeChat).toHaveBeenCalledWith('555')
    expect(m.send.mock.calls[0][0].text).toContain('Notifications stopped')
  })

  it('bot bloqué (my_chat_member « kicked ») : liaisons désactivées', async () => {
    await handleTelegramUpdate({
      update_id: 2,
      my_chat_member: { chat: { id: 555, type: 'private' }, new_chat_member: { status: 'kicked' } },
    })
    expect(m.revokeChat).toHaveBeenCalledWith('555')
  })

  it('groupe, autre bot ou débit dépassé : ignoré', async () => {
    await handleTelegramUpdate(message(`/start ${RAW}`, { chat: { id: -100, type: 'group' } }))
    await handleTelegramUpdate(message(`/start ${RAW}`, { from: { id: 9, is_bot: true } }))
    m.rateLimit.mockResolvedValue(false)
    await handleTelegramUpdate(message(`/start ${RAW}`))
    expect(m.consume).not.toHaveBeenCalled()
    expect(m.send).not.toHaveBeenCalled()
  })

  it('réponse refusée car le bot est bloqué : conversation désactivée', async () => {
    m.send.mockResolvedValue({ ok: false, error: 'telegram_403', blocked: true })
    await handleTelegramUpdate(message('bonjour'))
    expect(m.revokeChat).toHaveBeenCalledWith('555')
  })

  it('/start ou /menu d’une conversation déjà reliée : menu', async () => {
    m.loadCtx.mockResolvedValue({ vendor: { vendorId: 'v1' }, customer: [], links: [] })
    await handleTelegramUpdate(message('/start'))
    await handleTelegramUpdate(message('/menu'))
    expect(m.sendHome).toHaveBeenCalledTimes(2)
    expect(m.consume).not.toHaveBeenCalled()
  })

  it('/menu d’une conversation non reliée : accueil, pas de menu', async () => {
    m.loadCtx.mockResolvedValue({ vendor: null, customer: [], links: [] })
    await handleTelegramUpdate(message('/menu'))
    expect(m.sendHome).not.toHaveBeenCalled()
    expect(m.send.mock.calls[0][0].text).toContain('Flowmerce sends return claim notifications here')
    expect(m.send.mock.calls[0][0].text).not.toContain('My returns')
  })

  it('texte libre : recherche vendeur d’abord, rappel sinon', async () => {
    m.search.mockResolvedValueOnce(true)
    await handleTelegramUpdate(message('CMD-10482'))
    expect(m.search).toHaveBeenCalledWith('555', 'CMD-10482', undefined)
    expect(m.send).not.toHaveBeenCalled()

    await handleTelegramUpdate(message('bonjour'))
    expect(m.send.mock.calls[0][0].text).toContain('only sends notifications')
  })

  it('appui sur un bouton : transmis au menu, sous la même limite de débit', async () => {
    const cb = { id: 'cb1', from: { id: 555 }, message: { message_id: 9, chat: { id: 555, type: 'private' } }, data: 'vp:0' }
    await handleTelegramUpdate({ update_id: 3, callback_query: cb })
    expect(m.callback).toHaveBeenCalledWith(cb)

    m.callback.mockClear()
    m.rateLimit.mockResolvedValue(false)
    await handleTelegramUpdate({ update_id: 4, callback_query: cb })
    expect(m.callback).not.toHaveBeenCalled()
  })
})
