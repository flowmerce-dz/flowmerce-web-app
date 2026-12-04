// lib/telegram/client.ts — Flowmerce
//
// Envoi de messages par l'API Bot de Telegram (@FlowmerceBot).
//
// Infrastructure commune, comme lib/whatsapp/client.ts : ce module ne connaît
// ni les réclamations ni les liaisons, seulement « tel texte, à telle
// conversation ». Les envois sont « au mieux » : `sendTelegramMessage` ne
// lève jamais, il renvoie un résultat que l'appelant peut ignorer.
//
// Sécurité :
//   · l'adresse de l'API contient le jeton du bot : elle n'est JAMAIS
//     journalisée, ni dans un message d'erreur (les erreurs réseau de fetch
//     peuvent la citer — seul leur nom est conservé) ;
//   · `protect_content` : les messages du bot ne peuvent être ni transférés
//     ni enregistrés ;
//   · le texte est en HTML Telegram : toute valeur variable passe par
//     `escapeTelegramHtml`.

import { env } from '@/lib/env'
import { log } from '@/lib/logger'

const API_URL    = 'https://api.telegram.org'
const TIMEOUT_MS = 10_000

/**
 * Bouton-lien (`url`) ou bouton d'action (`callback`, renvoyé au webhook).
 * `callback` : 64 octets au plus, jamais de donnée personnelle — un code
 * court que le serveur revérifie à chaque appui (lib/telegram/menu.ts).
 */
export type TelegramButton =
  | { text: string; url: string }
  | { text: string; callback: string }

export interface TelegramMessage {
  chatId:    string
  /** HTML Telegram (<b>, <i>, <code>) ; valeurs variables déjà échappées. */
  text:      string
  /** Une ligne de boutons sous le message. */
  buttons?:  TelegramButton[]
  /** Plusieurs lignes de boutons ; prioritaire sur `buttons`. */
  keyboard?: TelegramButton[][]
}

/**
 * `blocked` : la personne a bloqué le bot, ou la conversation n'existe plus —
 * la liaison doit être désactivée. Toute autre erreur est passagère ou de
 * notre fait.
 */
export type TelegramSendResult =
  | { ok: true;  messageId: string }
  | { ok: false; error: string; blocked: boolean }

export function isTelegramConfigured(): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_BOT_USERNAME && env.TELEGRAM_WEBHOOK_SECRET)
}

/** Lien t.me qui ouvre le bot et lui transmet `payload` au « Démarrer ». */
export function telegramStartUrl(payload: string): string {
  return `https://t.me/${env.TELEGRAM_BOT_USERNAME}?start=${payload}`
}

export function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Telegram refuse un bouton dont l'adresse n'est pas une URL publique en
 * HTTPS (localhost, http://) : tout le message serait rejeté. Un tel bouton
 * est donc retiré, en développement notamment.
 */
function isPublicHttpsUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && u.hostname !== 'localhost' && !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)
  } catch {
    return false
  }
}

const CALLBACK_MAX_BYTES = 64

function markup(rows: TelegramButton[][] | undefined) {
  const clean = (rows ?? [])
    .map((row) =>
      row
        .filter((b) =>
          'url' in b ? isPublicHttpsUrl(b.url) : Buffer.byteLength(b.callback, 'utf8') <= CALLBACK_MAX_BYTES,
        )
        .map((b) => ('url' in b ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.callback })),
    )
    .filter((row) => row.length > 0)
  return clean.length > 0 ? { reply_markup: { inline_keyboard: clean } } : {}
}

function rowsOf(msg: { buttons?: TelegramButton[]; keyboard?: TelegramButton[][] }) {
  return msg.keyboard ?? (msg.buttons ? [msg.buttons] : undefined)
}

async function callTelegram(
  method: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; result?: unknown; errorCode?: number; description?: string }> {
  const res = await fetch(`${API_URL}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(body),
    signal:  AbortSignal.timeout(TIMEOUT_MS),
  })
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean; result?: unknown; error_code?: number; description?: string
  } | null
  return {
    ok:          res.ok && data?.ok === true,
    status:      res.status,
    result:      data?.result,
    errorCode:   data?.error_code,
    description: data?.description,
  }
}

export async function sendTelegramMessage(msg: TelegramMessage): Promise<TelegramSendResult> {
  if (!isTelegramConfigured()) return { ok: false, error: 'not_configured', blocked: false }

  try {
    const res = await callTelegram('sendMessage', {
      chat_id:              msg.chatId,
      text:                 msg.text,
      parse_mode:           'HTML',
      protect_content:      true,
      link_preview_options: { is_disabled: true },
      ...markup(rowsOf(msg)),
    })

    const messageId = (res.result as { message_id?: number } | undefined)?.message_id
    if (res.ok && messageId !== undefined) {
      log.info('telegram.sent', { messageId })
      return { ok: true, messageId: String(messageId) }
    }

    // 403 : bot bloqué ou compte supprimé ; 400 « chat not found » : conversation inconnue.
    const blocked =
      res.errorCode === 403 ||
      (res.errorCode === 400 && /chat not found|user is deactivated/i.test(res.description ?? ''))
    const error = `telegram_${res.errorCode ?? res.status}`
    log.error('telegram.send_error', { error, blocked, description: res.description })
    return { ok: false, error, blocked }
  } catch (err) {
    // Le message d'une erreur réseau peut contenir l'adresse, donc le jeton.
    const error = err instanceof Error ? err.name : 'unknown'
    log.error('telegram.send_error', { error })
    return { ok: false, error, blocked: false }
  }
}

/**
 * Remplace le texte et les boutons d'un message du bot (navigation dans le
 * menu : la conversation ne s'allonge pas à chaque appui).
 */
export async function editTelegramMessage(
  msg: TelegramMessage & { messageId: number },
): Promise<TelegramSendResult> {
  if (!isTelegramConfigured()) return { ok: false, error: 'not_configured', blocked: false }
  try {
    const res = await callTelegram('editMessageText', {
      chat_id:              msg.chatId,
      message_id:           msg.messageId,
      text:                 msg.text,
      parse_mode:           'HTML',
      link_preview_options: { is_disabled: true },
      ...markup(rowsOf(msg)),
    })
    // Même contenu qu'avant (double appui) : rien à changer, ce n'est pas une erreur.
    if (res.ok || /message is not modified/i.test(res.description ?? '')) {
      return { ok: true, messageId: String(msg.messageId) }
    }
    const blocked = res.errorCode === 403
    const error = `telegram_${res.errorCode ?? res.status}`
    log.error('telegram.edit_error', { error, blocked, description: res.description })
    return { ok: false, error, blocked }
  } catch (err) {
    const error = err instanceof Error ? err.name : 'unknown'
    log.error('telegram.edit_error', { error })
    return { ok: false, error, blocked: false }
  }
}

/** Arrête l'indicateur de chargement du bouton ; `text` : bulle brève facultative. */
export async function answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
  if (!isTelegramConfigured()) return
  try {
    await callTelegram('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text: text.slice(0, 200) } : {}),
    })
  } catch {
    // Sans conséquence : l'indicateur s'arrête seul après quelques secondes.
  }
}

/**
 * Appel libre de l'API Bot (déclaration du webhook, menu de commandes…).
 * Même garantie : le jeton n'apparaît dans aucun journal.
 */
export async function telegramApi(method: string, body: Record<string, unknown> = {}) {
  if (!isTelegramConfigured()) return { ok: false as const, description: 'not_configured' }
  try {
    const res = await callTelegram(method, body)
    return res.ok
      ? { ok: true as const, result: res.result }
      : { ok: false as const, description: res.description ?? `http_${res.status}` }
  } catch (err) {
    return { ok: false as const, description: err instanceof Error ? err.name : 'unknown' }
  }
}
