// POST /api/telegram/webhook — mises à jour envoyées par Telegram.
//
// Authentifié par l'en-tête X-Telegram-Bot-Api-Secret-Token, égal à
// TELEGRAM_WEBHOOK_SECRET (déclaré à Telegram par scripts/telegram-webhook.mjs).
// Sans lui : 401, et rien n'est lu.
//
// Toute mise à jour authentifiée reçoit 200, même en cas d'erreur interne :
// Telegram renverrait sinon la même mise à jour en boucle.

import { NextResponse, type NextRequest } from 'next/server'
import { env } from '@/lib/env'
import { log } from '@/lib/logger'
import { safeEqual } from '@/lib/telegram/crypto'
import { isTelegramConfigured } from '@/lib/telegram/client'
import { handleTelegramUpdate, type TelegramUpdate } from '@/lib/telegram/webhook'

export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 64 * 1024

export async function POST(req: NextRequest) {
  if (!isTelegramConfigured()) return new NextResponse(null, { status: 404 })

  const secret = req.headers.get('x-telegram-bot-api-secret-token') ?? ''
  if (!safeEqual(secret, env.TELEGRAM_WEBHOOK_SECRET ?? '')) {
    log.warn('telegram.webhook_unauthorized')
    return new NextResponse(null, { status: 401 })
  }

  const raw = await req.text()
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ ok: true })

  let update: TelegramUpdate
  try {
    update = JSON.parse(raw) as TelegramUpdate
  } catch {
    return NextResponse.json({ ok: true })
  }

  try {
    await handleTelegramUpdate(update)
  } catch (err) {
    log.error('telegram.webhook_error', { err: err instanceof Error ? err.name : 'unknown' })
  }
  return NextResponse.json({ ok: true })
}
