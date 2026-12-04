// lib/telegram/webhook.ts — Flowmerce
//
// Traitement des mises à jour reçues de Telegram (route
// /api/telegram/webhook, ou scripts/telegram-webhook.mjs en local).
//
// Seules les conversations privées sont traitées. Le bot comprend :
//   /start <jeton>   relie la conversation (lien créé par Flowmerce)
//   /start, /menu    menu (conversation reliée) ou message d'accueil
//   /stop            désactive toutes les liaisons de la conversation
//   autre texte      vendeur : recherche d'un numéro de commande ;
//                    sinon rappel — le bot ne fait qu'envoyer des notifications
// Les appuis sur les boutons (`callback_query`) : lib/telegram/menu.ts.
// Et la mise à jour `my_chat_member` : bot bloqué → liaisons désactivées.
//
// L'identité vient de Telegram (chat.id), jamais du texte reçu : le jeton
// est le seul élément fourni par l'utilisateur, et il est vérifié en base.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { sendTelegramMessage } from './client'
import { consumeLinkToken, revokeChat, sendLinkAlertEmail } from './links'
import {
  helpMessage,
  invalidLinkMessage,
  stoppedMessage,
  vendorLinkedMessage,
  welcomeMessage,
  type BuiltMessage,
} from './messages'
import { telegramSendClaimReceived } from './notify'
import { handleCallbackQuery, handleVendorSearch, loadChatContext, sendHome, type TelegramCallbackQuery } from './menu'

const CHAT_MAX       = 20
const CHAT_WINDOW_MS = 60_000

export interface TelegramUpdate {
  update_id: number
  message?: {
    chat: { id: number; type: string }
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string; language_code?: string }
    text?: string
  }
  callback_query?: TelegramCallbackQuery
  my_chat_member?: {
    chat: { id: number; type: string }
    new_chat_member?: { status?: string }
  }
}

function displayName(from: NonNullable<TelegramUpdate['message']>['from']): string | null {
  if (!from) return null
  const name = from.username ? `@${from.username}` : from.first_name?.trim()
  return name ? name.slice(0, 64) : null
}

async function reply(chatId: string, message: BuiltMessage): Promise<void> {
  const res = await sendTelegramMessage({ chatId, ...message })
  if (!res.ok && res.blocked) await revokeChat(chatId)
}

/** Ce que /start et /menu montrent : le menu si la conversation est reliée, sinon l'accueil. */
async function showHome(chatId: string, languageCode: string | undefined): Promise<void> {
  const ctx = await loadChatContext(chatId)
  if (ctx.vendor || ctx.customer.length > 0) return sendHome(chatId, languageCode)
  return reply(chatId, welcomeMessage())
}

async function handleStart(
  chatId: string,
  payload: string,
  telegramName: string | null,
  languageCode: string | undefined,
): Promise<void> {
  if (!payload) return showHome(chatId, languageCode)

  const result = await consumeLinkToken(payload, { chatId, telegramName })
  if (!result.ok) return reply(chatId, invalidLinkMessage())

  const { link, created } = result
  if (link.role === 'VENDOR') {
    const vendor = link.vendorId
      ? await prisma.vendor.findUnique({ where: { id: link.vendorId }, select: { companyName: true } })
      : null
    await reply(chatId, vendorLinkedMessage(vendor?.companyName ?? null))
  } else if (link.claimId) {
    await telegramSendClaimReceived(link, link.claimId)
  }

  if (created) await sendLinkAlertEmail(link)
}

export async function handleTelegramUpdate(update: TelegramUpdate): Promise<void> {
  const cb = update.callback_query
  if (cb) {
    const chatId = cb.message ? String(cb.message.chat.id) : null
    if (chatId && !(await checkRateLimit(`telegram:chat:${chatId}`, CHAT_MAX, CHAT_WINDOW_MS))) {
      log.warn('telegram.rate_limited')
      return
    }
    return handleCallbackQuery(cb)
  }

  // Bot bloqué (ou débloqué) par la personne.
  const member = update.my_chat_member
  if (member) {
    if (member.chat.type === 'private' && member.new_chat_member?.status === 'kicked') {
      await revokeChat(String(member.chat.id))
    }
    return
  }

  const msg = update.message
  if (!msg || msg.chat.type !== 'private' || msg.from?.is_bot) return

  const chatId = String(msg.chat.id)
  if (!(await checkRateLimit(`telegram:chat:${chatId}`, CHAT_MAX, CHAT_WINDOW_MS))) {
    log.warn('telegram.rate_limited')
    return
  }

  const text = msg.text?.trim() ?? ''
  const [command, ...rest] = text.split(/\s+/)
  const name = command?.toLowerCase().replace(/@\w+$/, '') ?? ''

  const languageCode = msg.from?.language_code
  if (name === '/start') return handleStart(chatId, rest[0] ?? '', displayName(msg.from), languageCode)
  if (name === '/stop') {
    await revokeChat(chatId)
    return reply(chatId, stoppedMessage())
  }
  if (name === '/menu') return showHome(chatId, languageCode)
  // Texte libre d'un vendeur : un numéro de commande à retrouver.
  if (text && !text.startsWith('/') && (await handleVendorSearch(chatId, text, languageCode))) return
  return reply(chatId, helpMessage())
}
