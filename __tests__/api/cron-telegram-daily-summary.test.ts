import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { send } = vi.hoisted(() => ({ send: vi.fn() }))

vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: 'c'.repeat(32) } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telegram/daily-summary', () => ({ sendDailySummaries: send }))

import { GET } from '@/app/api/cron/telegram-daily-summary/route'

const req = (auth?: string) =>
  new NextRequest('https://app.flowmerce.dz/api/cron/telegram-daily-summary', { headers: auth ? { authorization: auth } : {} })

beforeEach(() => {
  vi.clearAllMocks()
  send.mockResolvedValue({ considered: 1, sent: 1, skipped: 0, failed: 0 })
})

describe('GET /api/cron/telegram-daily-summary', () => {
  it('sans CRON_SECRET valable : 401, aucun envoi', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(`Bearer ${'x'.repeat(32)}`))).status).toBe(401)
    expect(send).not.toHaveBeenCalled()
  })

  it('appel de Vercel Cron : résumés envoyés, bilan renvoyé', async () => {
    const res = await GET(req(`Bearer ${'c'.repeat(32)}`))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, considered: 1, sent: 1, skipped: 0, failed: 0 })
  })
})
