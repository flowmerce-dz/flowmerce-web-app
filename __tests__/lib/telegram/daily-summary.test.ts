import { describe, it, expect, beforeEach, vi } from 'vitest'

const m = vi.hoisted(() => ({
  prisma: {
    telegramLink: { findMany: vi.fn(), updateMany: vi.fn() },
    claim:        { findMany: vi.fn(), count: vi.fn() },
  },
  send:       vi.fn(),
  configured: vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telegram/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/telegram/client')>()),
  isTelegramConfigured: m.configured,
  sendTelegramMessage:  m.send,
}))

import { sendDailySummaries } from '@/lib/telegram/daily-summary'
import { algiersDayKey, algiersMidnight, periodWindows, trendPercent } from '@/lib/telegram/stats'

// 3 décembre 2026, 9 h à Alger.
const NOW = new Date('2026-12-03T08:00:00Z')
const link = (id: string, chatId: string, vendorId = 'vendor-1') =>
  ({ id, chatId, vendorId, vendor: { companyName: 'Boutique X' } })

beforeEach(() => {
  vi.clearAllMocks()
  m.configured.mockReturnValue(true)
  m.send.mockResolvedValue({ ok: true, messageId: '1' })
  m.prisma.telegramLink.updateMany.mockResolvedValue({ count: 1 })
  m.prisma.claim.findMany.mockResolvedValue([
    { status: 'APPROVED', productName: 'A', mlInput: null, description: '' },
    { status: 'REJECTED', productName: 'B', mlInput: null, description: '' },
    { status: 'PENDING',  productName: 'A', mlInput: null, description: '' },
  ])
  m.prisma.claim.count.mockResolvedValue(4)
})

describe('heures d’Alger', () => {
  it('minuit, jour et fenêtres de période', () => {
    expect(algiersMidnight(NOW).toISOString()).toBe('2026-12-02T23:00:00.000Z')
    expect(algiersDayKey(new Date('2026-12-02T23:30:00Z'))).toBe('2026-12-03')
    const { current, previous } = periodWindows('w', NOW)
    expect(current.to.getTime() - current.from.getTime()).toBe(7 * 86_400_000)
    expect(previous.to).toEqual(current.from)
  })

  it('évolution : null sans période précédente', () => {
    expect(trendPercent(24, 20)).toBe(20)
    expect(trendPercent(5, 0)).toBeNull()
  })
})

describe('résumé du matin', () => {
  it('veille (Alger) résumée, trois langues, un envoi par conversation', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([link('l1', '1'), link('l2', '2')])
    const report = await sendDailySummaries(NOW)

    expect(report).toEqual({ considered: 2, sent: 2, skipped: 0, failed: 0 })
    const range = m.prisma.claim.findMany.mock.calls[0][0].where.createdAt
    expect(range).toEqual({ gte: new Date('2026-12-01T23:00:00Z'), lt: new Date('2026-12-02T23:00:00Z') })
    // Chiffres calculés une fois par boutique.
    expect(m.prisma.claim.findMany).toHaveBeenCalledTimes(1)
    expect(m.send.mock.calls[0][0]).toMatchObject({ bot: 'vendor' })
    expect(m.configured).toHaveBeenCalledWith('vendor')
    const text = m.send.mock.calls[0][0].text as string
    expect(text).toContain('02/12/2026')
    expect(text).toContain('ملخص الأمس')
    expect(text).toContain('Yesterday’s summary')
    expect(text).toContain('Nouvelles réclamations : 3')
    expect(text).toContain('En attente maintenant : 4')
  })

  it('ne cible que les liaisons actives qui l’ont activé et ne l’ont pas reçu aujourd’hui', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([])
    await sendDailySummaries(NOW)
    expect(m.prisma.telegramLink.findMany.mock.calls[0][0].where).toMatchObject({
      role: 'VENDOR', revokedAt: null, dailySummary: true,
      OR: [{ lastSummaryOn: null }, { lastSummaryOn: { not: '2026-12-03' } }],
    })
  })

  it('tâche relancée le même jour : jour déjà réservé, rien n’est renvoyé', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([link('l1', '1')])
    m.prisma.telegramLink.updateMany.mockResolvedValue({ count: 0 })
    expect(await sendDailySummaries(NOW)).toMatchObject({ sent: 0, skipped: 1 })
    expect(m.send).not.toHaveBeenCalled()
  })

  it('rien à dire (aucune réclamation hier, aucune en attente) : pas de message', async () => {
    m.prisma.telegramLink.findMany.mockResolvedValue([link('l1', '1')])
    m.prisma.claim.findMany.mockResolvedValue([])
    m.prisma.claim.count.mockResolvedValue(0)
    expect(await sendDailySummaries(NOW)).toMatchObject({ sent: 0, skipped: 1 })
    expect(m.send).not.toHaveBeenCalled()
  })

  it('Telegram non configuré : rien', async () => {
    m.configured.mockReturnValue(false)
    expect(await sendDailySummaries(NOW)).toEqual({ considered: 0, sent: 0, skipped: 0, failed: 0 })
    expect(m.prisma.telegramLink.findMany).not.toHaveBeenCalled()
  })
})
