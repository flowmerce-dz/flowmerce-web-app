// lib/telegram/links.ts — Flowmerce
//
// Liaison d'une conversation Telegram à un vendeur ou à un client final.
//
// Un bot ne peut écrire qu'à quelqu'un qui l'a démarré. Le lien
// t.me/<bot>?start=<jeton> transmet un jeton que SEUL ce module crée, et
// uniquement pour une personne déjà authentifiée :
//
//   · vendeur → session du tableau de bord : notifications de sa boutique ;
//   · client  → soumission du formulaire de retour : CETTE réclamation
//               seulement — avoir le lien du formulaire ne prouve pas la
//               possession de l'adresse ou du numéro.
//
// Sécurité :
//   · jeton aléatoire (32 octets), stocké haché, usage unique, 30 minutes ;
//   · le bot n'accepte jamais un numéro ou une adresse tapés à la main ;
//   · e-mail d'alerte à chaque nouvelle liaison quand une adresse est connue ;
//   · liaison désactivée par /stop, par le blocage du bot, ou depuis Flowmerce ;
//   · liaison client inutilisée après 180 jours sans activité.

import type { TelegramLink, TelegramLinkRole } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { env } from '@/lib/env'
import { escapeHtml, sendEmail } from '@/lib/email'
import { generateLinkToken, hashToken } from './crypto'
import { isTelegramConfigured, telegramStartUrl } from './client'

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
  if (!isTelegramConfigured()) return null
  const token = generateLinkToken()
  await prisma.telegramLinkToken.create({
    data: {
      ...scopeData(scope),
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LINK_TOKEN_TTL_MS),
    },
  })
  return telegramStartUrl(token)
}

/** Lien t.me pour le vendeur connecté. Null si Telegram n'est pas configuré. */
export function createVendorLinkUrl(userId: string, vendorId: string): Promise<string | null> {
  return createLinkToken({ role: 'VENDOR', userId, vendorId })
}

/** Lien t.me remis au client juste après la soumission du formulaire de retour. */
export function createClaimLinkUrl(claimId: string): Promise<string | null> {
  return createLinkToken({ role: 'CUSTOMER', claimId })
}

// ── Consommation (webhook) ───────────────────────────────────────────────────

export type ConsumeResult =
  | { ok: true; link: TelegramLink; created: boolean }
  | { ok: false; code: 'invalid_link' }

/**
 * Relie la conversation au périmètre du jeton. Usage unique, même si deux
 * « Démarrer » arrivent en parallèle. Un jeton vendeur n'est accepté que si
 * l'utilisateur possède toujours la boutique.
 */
export async function consumeLinkToken(
  rawToken: string,
  chat: { chatId: string; telegramName: string | null },
): Promise<ConsumeResult> {
  if (!LINK_TOKEN_RE.test(rawToken)) return { ok: false, code: 'invalid_link' }

  const token = await prisma.telegramLinkToken.findUnique({ where: { tokenHash: hashToken(rawToken) } })
  if (!token || token.usedAt || token.expiresAt.getTime() <= Date.now()) return { ok: false, code: 'invalid_link' }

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

/** /stop, bot bloqué, conversation introuvable : toutes les liaisons de la conversation. */
export async function revokeChat(chatId: string): Promise<number> {
  const r = await prisma.telegramLink.updateMany({
    where: { chatId, revokedAt: null },
    data:  { revokedAt: new Date() },
  })
  if (r.count > 0) log.info('telegram.chat_revoked', { count: r.count })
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

// ── Alerte de nouvelle liaison ───────────────────────────────────────────────

/** Adresse e-mail plausible, normalisée ; null sinon. */
function normalizeEmail(raw: string | null | undefined): string | null {
  const v = raw?.trim().toLowerCase()
  return v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null
}

/** Adresse à prévenir : celle du compte vendeur, ou celle de la réclamation. */
async function alertAddress(link: TelegramLink): Promise<string | null> {
  if (link.role === 'VENDOR' && link.userId) {
    const user = await prisma.user.findUnique({ where: { id: link.userId }, select: { email: true } })
    return normalizeEmail(user?.email)
  }
  if (link.claimId) {
    const claim = await prisma.claim.findUnique({ where: { id: link.claimId }, select: { customerEmail: true } })
    return normalizeEmail(claim?.customerEmail)
  }
  return null
}

/**
 * « Un compte Telegram a été relié » : permet de repérer une liaison faite à
 * l'insu du propriétaire. Au mieux : ne lève jamais.
 *
 * Vendeur : lien vers /dashboard/notifications. Client : il n'a pas d'espace
 * Flowmerce, l'e-mail lui indique d'envoyer /stop au bot.
 */
export async function sendLinkAlertEmail(link: TelegramLink): Promise<void> {
  try {
    const to = await alertAddress(link)
    if (!to) return

    const manage = link.role === 'VENDOR'
      ? `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')}/dashboard/notifications`
      : null
    const name   = link.telegramName ? ` (${link.telegramName})` : ''

    const paragraphs = [
      {
        dir: 'rtl',
        lines: [
          `تم ربط حساب Telegram${name} بإشعارات Flowmerce الخاصة بكم.`,
          manage
            ? 'إذا لم تقوموا بذلك، قوموا بإلغاء الربط من:'
            : 'إذا لم تقوموا بذلك، أرسلوا /stop إلى البوت لإلغاء الربط.',
        ],
      },
      {
        dir: 'ltr',
        lines: [
          `A Telegram account${name} was connected to your Flowmerce notifications.`,
          manage
            ? `If this wasn't you, disconnect it from:`
            : `If this wasn't you, send /stop to the bot to disconnect it.`,
        ],
      },
      {
        dir: 'ltr',
        lines: [
          `Un compte Telegram${name} a été relié à vos notifications Flowmerce.`,
          manage
            ? `Si ce n'est pas vous, déconnectez-le depuis :`
            : `Si ce n'est pas vous, envoyez /stop au bot pour le déconnecter.`,
        ],
      },
    ]

    const text = paragraphs
      .map((p) => [...p.lines, ...(manage ? [manage] : [])].join('\n'))
      .join('\n\n')
    const manageHtml = manage
      ? `<p style="margin:0;"><a href="${escapeHtml(manage)}" style="color:#2563eb;">${escapeHtml(manage)}</a></p>`
      : ''
    const html = `<!DOCTYPE html>
<html lang="fr"><body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;">
<tr><td style="padding:28px;">
${paragraphs.map((p) => `<div dir="${p.dir}" style="margin:0 0 20px;font-size:14px;line-height:1.6;">
${p.lines.map((l) => `<p style="margin:0 0 6px;">${escapeHtml(l)}</p>`).join('')}
${manageHtml}
</div>`).join('\n')}
</td></tr></table></body></html>`

    await sendEmail({
      to,
      subject: 'Telegram · ربط حساب · Account connected · Compte relié',
      text,
      html,
    })
  } catch (err) {
    log.error('telegram.link_alert_error', { err: err instanceof Error ? err.name : 'unknown' })
  }
}
