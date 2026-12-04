// lib/telegram/links.ts — Flowmerce
//
// Liaison d'une conversation Telegram à un vendeur ou à un client final.
//
// Un bot ne peut écrire qu'à quelqu'un qui l'a démarré. Le lien
// t.me/<bot>?start=<jeton> transmet un jeton que SEUL ce module crée, et
// uniquement pour une personne déjà authentifiée :
//
//   · vendeur → session du tableau de bord : notifications de sa boutique,
//               sur le bot marchand ;
//   · client  → soumission du formulaire de retour : CETTE réclamation
//               seulement, sur le bot client — avoir le lien du formulaire ne
//               prouve pas la possession de l'adresse ou du numéro.
//
// Sécurité :
//   · jeton aléatoire (32 octets), stocké haché, usage unique, 30 minutes ;
//   · un jeton n'est accepté que par le bot de son rôle ;
//   · le bot n'accepte jamais un numéro ou une adresse tapés à la main ;
//   · aucune notification (ni e-mail ni message) à la liaison, ni au vendeur
//     ni au client : ses liaisons sont visibles et révocables dans Flowmerce ;
//   · liaison désactivée par /stop, par le blocage du bot, ou depuis Flowmerce
//     — sur le seul bot concerné ;
//   · liaison client inutilisée après 180 jours sans activité.

import type { TelegramLink, TelegramLinkRole } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { generateLinkToken, hashToken } from './crypto'
import { isTelegramConfigured, telegramStartUrl, type TelegramBot } from './client'

/** Rôle des liaisons portées par chaque bot. */
export const BOT_ROLE: Record<TelegramBot, TelegramLinkRole> = { vendor: 'VENDOR', customer: 'CUSTOMER' }

export const LINK_TOKEN_TTL_MS      = 30 * 60_000
export const CUSTOMER_LINK_IDLE_MS  = 180 * 24 * 3_600_000
export const LINK_TOKEN_RE          = /^fmg_[A-Za-z0-9_-]{43}$/

type Scope =
  | { role: 'VENDOR';   userId: string; vendorId: string }
  | { role: 'CUSTOMER'; claimId: string }

function scopeData(s: Scope) {
  return {
    role:     s.role as TelegramLinkRole,
    userId:   s.role === 'VENDOR' ? s.userId : null,
    vendorId: s.role === 'VENDOR' ? s.vendorId : null,
    claimId:  s.role === 'CUSTOMER' ? s.claimId : null,
  }
}

// ── Jetons du lien « Démarrer » ──────────────────────────────────────────────

async function createLinkToken(scope: Scope): Promise<string | null> {
  const bot: TelegramBot = scope.role === 'VENDOR' ? 'vendor' : 'customer'
  if (!isTelegramConfigured(bot)) return null
  const token = generateLinkToken()
  await prisma.telegramLinkToken.create({
    data: {
      ...scopeData(scope),
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LINK_TOKEN_TTL_MS),
    },
  })
  return telegramStartUrl(bot, token)
}

/** Lien t.me (bot marchand) pour le vendeur connecté. Null si ce bot n'est pas configuré. */
export function createVendorLinkUrl(userId: string, vendorId: string): Promise<string | null> {
  return createLinkToken({ role: 'VENDOR', userId, vendorId })
}

/** Lien t.me (bot client) remis au client juste après la soumission du formulaire de retour. */
export function createClaimLinkUrl(claimId: string): Promise<string | null> {
  return createLinkToken({ role: 'CUSTOMER', claimId })
}

// ── Consommation (webhook) ───────────────────────────────────────────────────

export type ConsumeResult =
  | { ok: true; link: TelegramLink; created: boolean }
  | { ok: false; code: 'invalid_link' }

/**
 * Relie la conversation au périmètre du jeton. Usage unique, même si deux
 * « Démarrer » arrivent en parallèle. Un jeton n'est accepté que par le bot de
 * son rôle (vérifié avant de le consommer : collé dans l'autre bot, il reste
 * utilisable), et un jeton vendeur que si l'utilisateur possède toujours la
 * boutique.
 */
export async function consumeLinkToken(
  bot: TelegramBot,
  rawToken: string,
  chat: { chatId: string; telegramName: string | null },
): Promise<ConsumeResult> {
  if (!LINK_TOKEN_RE.test(rawToken)) return { ok: false, code: 'invalid_link' }

  const token = await prisma.telegramLinkToken.findUnique({ where: { tokenHash: hashToken(rawToken) } })
  if (!token || token.usedAt || token.expiresAt.getTime() <= Date.now()) return { ok: false, code: 'invalid_link' }
  if (token.role !== BOT_ROLE[bot]) return { ok: false, code: 'invalid_link' }

  const consumed = await prisma.telegramLinkToken.updateMany({
    where: { id: token.id, usedAt: null },
    data:  { usedAt: new Date() },
  })
  if (consumed.count !== 1) return { ok: false, code: 'invalid_link' }

  if (token.role === 'VENDOR') {
    const vendor = token.vendorId
      ? await prisma.vendor.findUnique({ where: { id: token.vendorId }, select: { userId: true } })
      : null
    if (!vendor || vendor.userId !== token.userId) return { ok: false, code: 'invalid_link' }
  } else if (!token.claimId) {
    return { ok: false, code: 'invalid_link' }
  }

  const scope = {
    role:     token.role,
    userId:   token.userId,
    vendorId: token.vendorId,
    claimId:  token.claimId,
  }

  // Même conversation, même périmètre, déjà active : on la rafraîchit.
  const existing = await prisma.telegramLink.findFirst({
    where: { chatId: chat.chatId, revokedAt: null, ...scope },
  })
  if (existing) {
    const link = await prisma.telegramLink.update({
      where: { id: existing.id },
      data:  { lastActiveAt: new Date(), telegramName: chat.telegramName },
    })
    return { ok: true, link, created: false }
  }

  const link = await prisma.telegramLink.create({
    data: { ...scope, chatId: chat.chatId, telegramName: chat.telegramName },
  })
  log.info('telegram.linked', { linkId: link.id, role: link.role })
  return { ok: true, link, created: true }
}

// ── Désactivation ────────────────────────────────────────────────────────────

/**
 * /stop, bot bloqué, conversation introuvable : toutes les liaisons de la
 * conversation sur CE bot. Celles de l'autre bot ne sont pas concernées.
 */
export async function revokeChat(bot: TelegramBot, chatId: string): Promise<number> {
  const r = await prisma.telegramLink.updateMany({
    where: { chatId, role: BOT_ROLE[bot], revokedAt: null },
    data:  { revokedAt: new Date() },
  })
  if (r.count > 0) log.info('telegram.chat_revoked', { bot, count: r.count })
  return r.count
}

export async function touchLinks(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  await prisma.telegramLink.updateMany({ where: { id: { in: ids } }, data: { lastActiveAt: new Date() } })
}

// ── Destinataires ────────────────────────────────────────────────────────────

/** Empreinte d'une conversation, pour le journal des notifications (jamais l'identifiant en clair). */
export function telegramChatHash(chatId: string): string {
  return hashToken(`tg:${chatId}`)
}

/** Une liaison par conversation : un même compte ne reçoit jamais deux fois le message. */
function oncePerChat<T extends { chatId: string }>(links: T[]): T[] {
  const seen = new Set<string>()
  return links.filter((l) => (seen.has(l.chatId) ? false : (seen.add(l.chatId), true)))
}

/** Liaisons vendeur actives, hors pause (⏸ dans le menu du bot). */
export async function vendorRecipients(vendorId: string) {
  const links = await prisma.telegramLink.findMany({
    where:   {
      role: 'VENDOR', vendorId, revokedAt: null,
      OR:   [{ pausedUntil: null }, { pausedUntil: { lte: new Date() } }],
    },
    select:  { id: true, chatId: true },
    orderBy: { createdAt: 'asc' },
  })
  return oncePerChat(links)
}

/** Liaisons client actives de cette réclamation (faites depuis le formulaire de retour). */
export async function customerRecipients(claim: { id: string }) {
  const links = await prisma.telegramLink.findMany({
    where: {
      role:         'CUSTOMER',
      claimId:      claim.id,
      revokedAt:    null,
      lastActiveAt: { gte: new Date(Date.now() - CUSTOMER_LINK_IDLE_MS) },
    },
    select:  { id: true, chatId: true },
    orderBy: { createdAt: 'asc' },
  })
  return oncePerChat(links)
}

// ── Gestion depuis Flowmerce ─────────────────────────────────────────────────

export async function listVendorLinks(vendorId: string) {
  return prisma.telegramLink.findMany({
    where:   { role: 'VENDOR', vendorId, revokedAt: null },
    select:  { id: true, telegramName: true, createdAt: true, lastActiveAt: true, dailySummary: true, pausedUntil: true },
    orderBy: { createdAt: 'desc' },
  })
}

/** Réglages d'une liaison de CETTE boutique (même garde que la révocation). */
export async function updateVendorLinkSettings(
  vendorId: string,
  linkId: string,
  data: { dailySummary?: boolean; pausedUntil?: null },
): Promise<boolean> {
  const r = await prisma.telegramLink.updateMany({
    where: { id: linkId, role: 'VENDOR', vendorId, revokedAt: null },
    data,
  })
  return r.count === 1
}

/** Ne révoque qu'une liaison de CETTE boutique, quel que soit l'identifiant reçu. */
export async function revokeVendorLink(vendorId: string, linkId: string): Promise<boolean> {
  const r = await prisma.telegramLink.updateMany({
    where: { id: linkId, role: 'VENDOR', vendorId, revokedAt: null },
    data:  { revokedAt: new Date() },
  })
  return r.count === 1
}
