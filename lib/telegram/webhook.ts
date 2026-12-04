// lib/telegram/webhook.ts — Flowmerce
//
// Traitement des mises à jour reçues de Telegram (route
// /api/telegram/<bot>/webhook, ou scripts/telegram-webhook.mjs en local).
//
// Deux bots : chacun ne voit et ne modifie que les liaisons de son rôle
// (bot marchand → VENDOR, bot client → CUSTOMER).
//
// Seules les conversations privées sont traitées. Chaque bot comprend :
//   /start <jeton>   relie la conversation (lien créé par Flowmerce) ;
//                    bot client : la décision si la réclamation est déjà
//                    tranchée, sinon bienvenue avec le statut de la demande
//   /start, /menu    menu (conversation reliée) ou message d'accueil
//   /stop            désactive les liaisons de la conversation sur ce bot
//   autre texte      bot marchand : recherche d'un numéro de commande ;
//                    sinon rappel — le bot ne fait qu'envoyer des notifications
// Les appuis sur les boutons (`callback_query`) : lib/telegram/menu.ts.
// Et la mise à jour `my_chat_member` : bot bloqué → liaisons désactivées.
//
// L'identité vient de Telegram (chat.id), jamais du texte reçu : le jeton
// est le seul élément fourni par l'utilisateur, et il est vérifié en base.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { sendTelegramMessage, type TelegramBot } from './client'
import { consumeLinkToken, revokeChat, sendLinkAlertEmail } from './links'
import {
  helpMessage,
  invalidLinkMessage,
  stoppedMessage,
  vendorLinkedMessage,
  welcomeMessage,
  type BuiltMessage,
} from './messages'
import { telegramWelcomeCustomer } from './notify'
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

async function reply(bot: TelegramBot, chatId: string, message: BuiltMessage): Promise<void> {
  const res = await sendTelegramMessage({ bot, chatId, ...message })
  if (!res.ok && res.blocked) await revokeChat(bot, chatId)
}

/** Ce que /start et /menu montrent : le menu si la conversation est reliée, sinon l'accueil. */
async function showHome(bot: TelegramBot, chatId: string, languageCode: string | undefined): Promise<void> {
  const ctx = await loadChatContext(bot, chatId)
  if (ctx.vendor || ctx.customer.length > 0) return sendHome(bot, chatId, languageCode)
  return reply(bot, chatId, welcomeMessage(bot))
}

async function handleStart(
  bot: TelegramBot,
  chatId: string,
  payload: string,
  telegramName: string | null,
  languageCode: string | undefined,
): Promise<void> {
  if (!payload) return showHome(bot, chatId, languageCode)

  const result = await consumeLinkToken(bot, payload, { chatId, telegramName })
  if (!result.ok) return reply(bot, chatId, invalidLinkMessage(bot))

  // Client : la décision si elle est déjà prise, sinon bienvenue avec le
  // statut de sa demande. Pas d'e-mail d'alerte.
  const { link, created } = result
  if (link.role !== 'VENDOR') return telegramWelcomeCustomer(link)

  const vendor = link.vendorId
    ? await prisma.vendor.findUnique({ where: { id: link.vendorId }, select: { companyName: true } })
    : null
  await reply(bot, chatId, vendorLinkedMessage(vendor?.companyName ?? null))
  if (created) await sendLinkAlertEmail(link)
}

export async function handleTelegramUpdate(bot: TelegramBot, update: TelegramUpdate): Promise<void> {
  const cb = update.callback_query
  if (cb) {
    const chatId = cb.message ? String(cb.message.chat.id) : null
    if (chatId && !(await checkRateLimit(`telegram:${bot}:chat:${chatId}`, CHAT_MAX, CHAT_WINDOW_MS))) {
      log.warn('telegram.rate_limited', { bot })
      return
    }
    return handleCallbackQuery(bot, cb)
  }

  // Bot bloqué (ou débloqué) par la personne.
  const member = update.my_chat_member
  if (member) {
    if (member.chat.type === 'private' && member.new_chat_member?.status === 'kicked') {
      await revokeChat(bot, String(member.chat.id))
    }
    return
  }

  const msg = update.message
  if (!msg || msg.chat.type !== 'private' || msg.from?.is_bot) return

  const chatId = String(msg.chat.id)
  if (!(await checkRateLimit(`telegram:${bot}:chat:${chatId}`, CHAT_MAX, CHAT_WINDOW_MS))) {
    log.warn('telegram.rate_limited', { bot })
    return
  }

  const text = msg.text?.trim() ?? ''
  const [command, ...rest] = text.split(/\s+/)
  const name = command?.toLowerCase().replace(/@\w+$/, '') ?? ''

  const languageCode = msg.from?.language_code
  if (name === '/start') return handleStart(bot, chatId, rest[0] ?? '', displayName(msg.from), languageCode)
  if (name === '/stop') {
    await revokeChat(bot, chatId)
    return reply(bot, chatId, stoppedMessage())
  }
  if (name === '/menu') return showHome(bot, chatId, languageCode)
  // Texte libre d'un vendeur (bot marchand) : un numéro de commande à retrouver.
  if (bot === 'vendor' && text && !text.startsWith('/') && (await handleVendorSearch(chatId, text, languageCode))) return
  return reply(bot, chatId, helpMessage())
}
