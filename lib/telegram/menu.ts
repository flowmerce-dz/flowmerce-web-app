// lib/telegram/menu.ts — Flowmerce
//
// Menus interactifs des deux bots : bot client (📦 Mes retours, fiche de
// suivi) et bot marchand (📥 En attente, 📊 Résumé, 🔍 recherche, ⚙️ Réglages).
// Chaque bot ne charge que les liaisons de son rôle : le bot marchand n'a
// jamais d'écran client, et inversement.
//
// Sécurité — le cœur de ce module :
//   · l'identité est la conversation Telegram (chat.id, fournie par
//     Telegram), jamais une donnée du bouton ;
//   · un bouton ne transporte qu'un code court (« vd:<id>:<page> ») ; à
//     chaque appui, le serveur recharge les liaisons ACTIVES de la
//     conversation et vérifie que la réclamation demandée en fait partie —
//     un bouton fabriqué ne donne accès à rien de plus ;
//   · le vendeur voit le prénom et le nom de son client, jamais son
//     téléphone ni son e-mail ; le client ne voit jamais le score de fraude
//     ni les données internes ;
//   · une réclamation refusée d'office reste invisible du vendeur, comme sur
//     le tableau de bord.
//
// Langue : un seul bloc, dans la langue du menu (lib/telegram/i18n.ts).

import type { TelegramLink } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { isVendorDecision, type ClaimTypeValue } from '@/lib/constants'
import { extractReturnReason } from '@/lib/services/product-returns'
import { customerVisibleNote } from '@/lib/claim-customer-note'
import { DECISION_LABELS, TYPE_LABELS, reasonLabel } from '@/lib/whatsapp/claim-templates'
import {
  answerCallbackQuery,
  editTelegramMessage,
  escapeTelegramHtml as esc,
  sendTelegramMessage,
  type TelegramBot,
  type TelegramButton,
} from './client'
import { BOT_LANGS, BOT_TEXT, LANGUAGE_NAMES, isBotLang, resolveLang, type BotLang } from './i18n'
import { BOT_ROLE, CUSTOMER_LINK_IDLE_MS, revokeChat, telegramChatHash } from './links'
import { MENU_CALLBACK, decisionTitle, formatTelegramDate } from './messages'
import { appUrl } from './notify'
import { claimLogistics } from '@/lib/delivery/logistic-status'
import {
  algiersMidnight,
  periodWindows,
  trendPercent,
  vendorPendingCount,
  vendorReceivedCount,
  vendorStats,
  type SummaryPeriod,
} from './stats'

const PAGE_SIZE = 5
const DAY_MS    = 86_400_000
const SEARCH_MAX = 64

export interface Screen {
  text:     string
  keyboard: TelegramButton[][]
}

// ── Contexte de la conversation ──────────────────────────────────────────────

export interface ChatContext {
  /** Bot de la conversation : il ne voit que les liaisons de son rôle. */
  bot:      TelegramBot
  chatId:   string
  lang:     BotLang
  links:    TelegramLink[]
  /** Liaison vendeur la plus récente : boutique du menu. */
  vendor:   (TelegramLink & { vendorId: string; shop: string }) | null
  customer: TelegramLink[]
}

/** Liaisons ACTIVES de la conversation sur ce bot, relues à chaque message ou appui. */
export async function loadChatContext(
  bot: TelegramBot,
  chatId: string,
  telegramLanguageCode?: string | null,
): Promise<ChatContext> {
  const links = await prisma.telegramLink.findMany({
    where:   { chatId, role: BOT_ROLE[bot], revokedAt: null },
    orderBy: { createdAt: 'desc' },
  })
  const idleLimit = Date.now() - CUSTOMER_LINK_IDLE_MS
  const customer  = links.filter((l) => l.role === 'CUSTOMER' && l.lastActiveAt.getTime() >= idleLimit)
  const vendorLink = links.find((l) => l.role === 'VENDOR' && l.vendorId)

  let vendor: ChatContext['vendor'] = null
  if (vendorLink?.vendorId) {
    const v = await prisma.vendor.findUnique({ where: { id: vendorLink.vendorId }, select: { companyName: true } })
    if (v) vendor = { ...vendorLink, vendorId: vendorLink.vendorId, shop: v.companyName }
  }

  const override = links.find((l) => l.language)?.language
  return { bot, chatId, lang: resolveLang(override, telegramLanguageCode), links, vendor, customer }
}

/** Réclamations visibles par le client de cette conversation : une par liaison faite depuis le formulaire. */
function customerClaimIds(ctx: ChatContext): string[] {
  return [...new Set(ctx.customer.flatMap((l) => (l.claimId ? [l.claimId] : [])))]
}

// ── Petits utilitaires d'affichage ───────────────────────────────────────────

const shortDate = (d: Date) => formatTelegramDate(d).slice(0, 5)

/** « Libellé : valeur » en français, « Label: value » ailleurs. */
const sep = (lang: BotLang) => (lang === 'fr' ? ' : ' : ': ')

function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] || full.trim()
}

function pages(total: number): number {
  return Math.max(1, Math.ceil(total / PAGE_SIZE))
}

function clampPage(raw: string | undefined, total: number): number {
  const n = Number.parseInt(raw ?? '0', 10)
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), pages(total) - 1) : 0
}

function pager(prefix: string, page: number, total: number, lang: BotLang): TelegramButton[] {
  if (pages(total) <= 1) return []
  const row: TelegramButton[] = []
  // En arabe, la lecture va de droite à gauche : « suivant » pointe à gauche.
  const [prev, next] = lang === 'ar' ? ['▶', '◀'] : ['◀', '▶']
  if (page > 0) row.push({ text: prev, callback: `${prefix}:${page - 1}` })
  row.push({ text: BOT_TEXT[lang].page(page + 1, pages(total)), callback: `${prefix}:${page}` })
  if (page < pages(total) - 1) row.push({ text: next, callback: `${prefix}:${page + 1}` })
  return row
}

const STATUS_ICON: Record<string, string> = { PENDING: '⏳', IN_PROGRESS: '🔄', APPROVED: '✅', REJECTED: '❌' }

// ── Écrans ───────────────────────────────────────────────────────────────────

export function homeScreen(ctx: ChatContext): Screen {
  const t = BOT_TEXT[ctx.lang]
  if (!ctx.vendor && ctx.customer.length === 0) {
    return { text: t.notLinked, keyboard: [] }
  }

  const lines = [t.menuTitle, t.menuHint, '']
  const keyboard: TelegramButton[][] = []

  if (ctx.vendor) {
    lines.push(t.vendorSection(esc(ctx.vendor.shop)))
    keyboard.push(
      [{ text: t.btnPending, callback: 'vp:0' }, { text: t.btnSummary, callback: 'vs:w' }],
      [{ text: t.btnDashboard, url: appUrl('/dashboard') }, { text: t.btnSettings, callback: 'vg' }],
    )
  }
  if (ctx.customer.length > 0) {
    lines.push(t.customerSection)
    keyboard.push([{ text: t.btnMyReturns, callback: 'cl:0' }])
  }
  keyboard.push([{ text: t.btnLanguage, callback: 'lg' }])
  if (ctx.vendor) lines.push('', t.searchHint)

  return { text: lines.join('\n'), keyboard }
}

async function customerListScreen(ctx: ChatContext, rawPage?: string): Promise<Screen> {
  const t   = BOT_TEXT[ctx.lang]
  const ids = customerClaimIds(ctx)
  const where = { id: { in: ids } }

  const [total, open, done] = await Promise.all([
    prisma.claim.count({ where }),
    prisma.claim.count({ where: { ...where, status: { in: ['PENDING', 'IN_PROGRESS'] } } }),
    prisma.claim.count({ where: { ...where, status: { in: ['APPROVED', 'REJECTED'] } } }),
  ])
  const page = clampPage(rawPage, total)
  const rows = await prisma.claim.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    skip:    page * PAGE_SIZE,
    take:    PAGE_SIZE,
    select:  { id: true, orderId: true, status: true, vendor: { select: { companyName: true } } },
  })

  const text = [t.myReturnsTitle, total === 0 ? t.myReturnsEmpty : t.myReturnsCounts(total, open, done)].join('\n')
  const keyboard: TelegramButton[][] = rows.map((r) => [{
    text:     `${STATUS_ICON[r.status] ?? '•'} #${r.orderId} · ${r.vendor.companyName}`.slice(0, 60),
    callback: `cd:${r.id}:${page}`,
  }])
  const nav = pager('cl', page, total, ctx.lang)
  if (nav.length) keyboard.push(nav)
  keyboard.push([{ text: t.btnHome, callback: 'h' }])
  return { text, keyboard }
}

async function customerDetailScreen(ctx: ChatContext, claimId: string, backPage: string): Promise<Screen> {
  const t   = BOT_TEXT[ctx.lang]
  const ids = customerClaimIds(ctx)
  const back: TelegramButton[] = [{ text: t.btnBack, callback: `cl:${backPage}` }]

  const claim = ids.includes(claimId)
    ? await prisma.claim.findUnique({
        where:  { id: claimId },
        select: {
          orderId: true, productName: true, status: true, aiDecision: true, type: true, createdAt: true,
          mlInput: true, description: true, prediction: true,
          vendor:         { select: { companyName: true } },
          decisionEvents: { orderBy: { createdAt: 'asc' }, select: { createdAt: true, newStatus: true } },
          deliveryOperations: {
            select: {
              type: true, requestStatus: true, logisticStatus: true, manualStep: true,
              parcels: { select: { role: true, trackingNumber: true } },
            },
          },
        },
      })
    : null
  if (!claim) return { text: t.unavailable, keyboard: [back] }

  const decided  = claim.status === 'APPROVED' || claim.status === 'REJECTED'
  const reviewed = claim.status !== 'PENDING'
  const firstEvent    = claim.decisionEvents[0]?.createdAt ?? null
  const decisionEvent = [...claim.decisionEvents].reverse().find((e) => e.newStatus === 'APPROVED' || e.newStatus === 'REJECTED')
  const reason = extractReturnReason(claim.mlInput, claim.description)
  // Jamais `override.note` : il peut porter le motif interne d'une correction.
  const note   = customerVisibleNote(claim.prediction)

  const lines = [
    `📦 <b>${esc(claim.orderId)}</b> · ${esc(claim.vendor.companyName)}`,
    [claim.productName ? esc(claim.productName) : null, reason ? esc(reasonLabel(reason, null)[ctx.lang]) : null]
      .filter(Boolean).join(' · ') || null,
    '',
    `✅ ${t.stepReceived} · ${shortDate(claim.createdAt)}`,
    `${reviewed ? '✅' : '⏳'} ${t.stepReview}${reviewed && firstEvent ? ` · ${shortDate(firstEvent)}` : ''}`,
    `${decided ? '✅' : '⏳'} ${t.stepDecision}${decided && decisionEvent ? ` · ${shortDate(decisionEvent.createdAt)}` : ' · —'}`,
  ]
  if (decided) {
    const d = decisionTitle(claim.status as 'APPROVED' | 'REJECTED', isVendorDecision(claim.aiDecision) ? claim.aiDecision : null, ctx.lang)
    lines.push('', `${d.emoji} <b>${t.decisionLabel}${sep(ctx.lang)}${d.title}</b>`)
  }
  if (note) {
    lines.push('', `💬 ${t.shopMessage}${sep(ctx.lang).trimEnd()}`, `« ${esc(note.slice(0, 500))} »`)
  }

  // Opération logistique créée chez le transporteur : statut et n° de suivi.
  // Une création en cours ou échouée reste interne au marchand.
  const logistics = claimLogistics(claim.deliveryOperations)
  if (logistics && logistics.key !== 'REQUEST_PENDING' && logistics.key !== 'REQUEST_FAILED' && logistics.key !== 'REQUEST_UNCERTAIN') {
    const op       = claim.deliveryOperations.find((o) => o.type === logistics.type)
    const tracking = op?.parcels.find((p) => p.role === 'NEW')?.trackingNumber
      ?? op?.parcels.find((p) => p.role === 'RETURN')?.trackingNumber
    lines.push('', `🚚 <b>${t.logisticsLabel}${sep(ctx.lang)}${t.logisticsStatus[logistics.key]}</b>`)
    if (tracking) lines.push(`${t.trackingLabel}${sep(ctx.lang)}<code>${esc(tracking)}</code>`)
  }

  return { text: lines.filter((l): l is string => l !== null).join('\n'), keyboard: [back, [{ text: t.btnHome, callback: 'h' }]] }
}

const PENDING_STATUSES = ['PENDING', 'IN_PROGRESS'] as const

async function vendorPendingScreen(ctx: ChatContext, rawPage?: string): Promise<Screen> {
  const t = BOT_TEXT[ctx.lang]
  const v = ctx.vendor!
  const where = { vendorId: v.vendorId, policyRejected: false, status: { in: [...PENDING_STATUSES] } }

  const total = await prisma.claim.count({ where })
  const page  = clampPage(rawPage, total)
  const rows  = await prisma.claim.findMany({
    where,
    orderBy: { createdAt: 'asc' },
    skip:    page * PAGE_SIZE,
    take:    PAGE_SIZE,
    select:  { id: true, orderId: true, customerName: true, createdAt: true, aiDecision: true },
  })

  const now = Date.now()
  const text = [t.pendingTitle(esc(v.shop)), total === 0 ? t.pendingEmpty : t.pendingCount(total)].join('\n')
  const keyboard: TelegramButton[][] = rows.map((r) => {
    const days = Math.floor((now - r.createdAt.getTime()) / DAY_MS)
    const ai   = isVendorDecision(r.aiDecision) ? ` · ${DECISION_LABELS[r.aiDecision][ctx.lang]}` : ''
    return [{
      text:     `#${r.orderId} · ${firstName(r.customerName)} · ${days === 0 ? t.ageToday : t.age(days)}${ai}`.slice(0, 60),
      callback: `vd:${r.id}:${page}`,
    }]
  })
  const nav = pager('vp', page, total, ctx.lang)
  if (nav.length) keyboard.push(nav)
  keyboard.push([{ text: t.btnSummary, callback: 'vs:w' }, { text: t.btnHome, callback: 'h' }])
  return { text, keyboard }
}

async function vendorDetailScreen(ctx: ChatContext, claimId: string, backPage: string | null): Promise<Screen> {
  const t = BOT_TEXT[ctx.lang]
  const v = ctx.vendor!
  const back: TelegramButton[] = backPage !== null
    ? [{ text: t.btnBack, callback: `vp:${backPage}` }, { text: t.btnHome, callback: 'h' }]
    : [{ text: t.btnPending, callback: 'vp:0' }, { text: t.btnHome, callback: 'h' }]

  // Filtre sur la boutique de la conversation : un identifiant d'une autre boutique ne renvoie rien.
  const claim = await prisma.claim.findFirst({
    where:  { id: claimId, vendorId: v.vendorId, policyRejected: false },
    select: {
      id: true, orderId: true, customerName: true, productName: true, type: true, status: true,
      aiDecision: true, aiScore: true, createdAt: true, mlInput: true, description: true,
    },
  })
  if (!claim) return { text: t.unavailable, keyboard: [back] }

  const s = (label: string) => `${label}${sep(ctx.lang)}`
  const reason = extractReturnReason(claim.mlInput, claim.description)
  const type   = claim.type ? TYPE_LABELS[claim.type as ClaimTypeValue] : null
  const ai     = isVendorDecision(claim.aiDecision)
    ? `${DECISION_LABELS[claim.aiDecision][ctx.lang]}${claim.aiScore != null ? ` (${Math.round(claim.aiScore * 100)}%)` : ''}`
    : t.aiPending
  const status = claim.status as keyof typeof t.statuses

  const lines = [
    `🧾 <b>${esc(claim.orderId)}</b> · ${esc(v.shop)}`,
    '',
    `${s(t.customer)}${esc(claim.customerName)}`,
    claim.productName ? `${s(t.product)}${esc(claim.productName)}` : null,
    reason ? `${s(t.reason)}${esc(reasonLabel(reason, null)[ctx.lang])}` : null,
    type ? `${s(t.request)}${type[ctx.lang]}` : null,
    `${s(t.ai)}${ai}`,
    `${s(t.status)}${STATUS_ICON[status] ?? ''} ${t.statuses[status] ?? status}`,
    `${s(t.receivedAt)}${formatTelegramDate(claim.createdAt)}`,
  ]
  return {
    text:     lines.filter((l): l is string => l !== null).join('\n'),
    keyboard: [[{ text: t.btnReview, url: appUrl(`/dashboard/claims/${claim.id}`) }], back],
  }
}

function trend(current: number, previous: number): string {
  const pct = trendPercent(current, previous)
  if (pct === null) return ''
  if (pct === 0) return '  ='
  return `  ${pct > 0 ? '↑' : '↓'} ${Math.abs(pct)}%`
}

async function vendorSummaryScreen(ctx: ChatContext, rawPeriod?: string): Promise<Screen> {
  const t = BOT_TEXT[ctx.lang]
  const v = ctx.vendor!
  const period: SummaryPeriod = rawPeriod === 'd' || rawPeriod === 'm' ? rawPeriod : 'w'
  const { current, previous } = periodWindows(period)

  const [stats, prevReceived, pendingNow] = await Promise.all([
    vendorStats(v.vendorId, current.from, current.to),
    vendorReceivedCount(v.vendorId, previous.from, previous.to),
    vendorPendingCount(v.vendorId),
  ])

  const s = (label: string) => `${label}${sep(ctx.lang)}`
  const lines = [`📊 <b>${t.summaryTitle[period]}</b> · ${esc(v.shop)}`, '']
  if (stats.received === 0) {
    lines.push(t.summaryEmpty)
  } else {
    const decided = stats.approved + stats.rejected
    lines.push(
      `📩 ${s(t.received)}<b>${stats.received}</b>${trend(stats.received, prevReceived)}`,
      `✅ ${s(t.approved)}${stats.approved}${decided > 0 ? ` (${Math.round((stats.approved / decided) * 100)}%)` : ''}`,
      `❌ ${s(t.rejected)}${stats.rejected}`,
    )
    if (stats.topReason) {
      lines.push(`🏷 ${s(t.topReason)}${esc(reasonLabel(stats.topReason.reason, null)[ctx.lang])} (${stats.topReason.count})`)
    }
    if (stats.topProduct) {
      lines.push(`📦 ${s(t.topProduct)}${esc(stats.topProduct.name)} (${stats.topProduct.count})`)
    }
  }
  lines.push('', `📥 ${s(t.pendingNow)}<b>${pendingNow}</b>`)

  const tabs: TelegramButton[] = (['d', 'w', 'm'] as const).map((p) => ({
    text:     `${p === period ? '• ' : ''}${t.periodTab[p]}`,
    callback: `vs:${p}`,
  }))
  return {
    text:     lines.join('\n'),
    keyboard: [tabs, [{ text: t.btnPending, callback: 'vp:0' }, { text: t.btnHome, callback: 'h' }]],
  }
}

function settingsScreen(ctx: ChatContext): Screen {
  const t = BOT_TEXT[ctx.lang]
  const vendorLinks = ctx.links.filter((l) => l.role === 'VENDOR')
  const pausedUntil = vendorLinks
    .map((l) => l.pausedUntil)
    .filter((d): d is Date => d !== null && d.getTime() > Date.now())
    .sort((a, b) => b.getTime() - a.getTime())[0]
  const morning = vendorLinks.some((l) => l.dailySummary)

  const lines = [
    t.settingsTitle,
    '',
    pausedUntil ? t.pausedUntil(formatTelegramDate(pausedUntil)) : t.active,
    t.pauseHint,
    '',
    morning ? t.morningOn : t.morningOff,
    t.morningHint,
  ]
  const keyboard: TelegramButton[][] = [
    pausedUntil
      ? [{ text: t.btnResume, callback: 'vz:off' }]
      : [{ text: t.btnPause1h, callback: 'vz:1h' }, { text: t.btnPauseTomorrow, callback: 'vz:tm' }],
    [{ text: morning ? t.btnMorningDisable : t.btnMorningEnable, callback: 'vm' }],
    [{ text: t.btnLanguage, callback: 'lg' }, { text: t.btnHome, callback: 'h' }],
  ]
  return { text: lines.join('\n'), keyboard }
}

function languageScreen(ctx: ChatContext): Screen {
  const t = BOT_TEXT[ctx.lang]
  const override = ctx.links.find((l) => l.language)?.language
  return {
    text: t.languageTitle,
    keyboard: [
      BOT_LANGS.map((l) => ({ text: `${override === l ? '• ' : ''}${LANGUAGE_NAMES[l]}`, callback: `lg:${l}` })),
      [{ text: `${!override ? '• ' : ''}${t.languageAuto}`, callback: 'lg:auto' }],
      [{ text: t.btnHome, callback: 'h' }],
    ],
  }
}

// ── Actions ──────────────────────────────────────────────────────────────────

async function setPause(ctx: ChatContext, mode: string): Promise<void> {
  const now = new Date()
  const until =
    mode === '1h' ? new Date(now.getTime() + 3_600_000)
    : mode === 'tm' ? new Date(algiersMidnight(now).getTime() + DAY_MS + 8 * 3_600_000)
    : null
  await prisma.telegramLink.updateMany({
    where: { chatId: ctx.chatId, role: 'VENDOR', revokedAt: null },
    data:  { pausedUntil: until },
  })
}

async function toggleMorning(ctx: ChatContext): Promise<void> {
  const on = ctx.links.some((l) => l.role === 'VENDOR' && l.dailySummary)
  await prisma.telegramLink.updateMany({
    where: { chatId: ctx.chatId, role: 'VENDOR', revokedAt: null },
    data:  { dailySummary: !on },
  })
}

async function setLanguage(ctx: ChatContext, value: string): Promise<void> {
  const language = isBotLang(value) ? value : null
  await prisma.telegramLink.updateMany({
    where: { chatId: ctx.chatId, role: BOT_ROLE[ctx.bot], revokedAt: null },
    data:  { language },
  })
}

/** Appui sur « Menu » d'une notification : la notification est marquée « ouverte ». */
// Une même personne peut avoir rejoint les deux bots : même chat.id, mais
// numérotation des messages propre à chaque bot. Le destinataire (VENDOR /
// CUSTOMER) désigne le bon journal.
async function markOpened(bot: TelegramBot, chatId: string, messageId: number): Promise<void> {
  await prisma.claimNotificationLog.updateMany({
    where: {
      channel:           'TELEGRAM',
      recipient:         BOT_ROLE[bot],
      telegramChatHash:  telegramChatHash(chatId),
      providerMessageId: String(messageId),
      openedAt:          null,
    },
    data: { openedAt: new Date() },
  })
}

/** Écran demandé par un bouton. Null : code inconnu ou rôle absent. */
async function screenFor(ctx: ChatContext, data: string, languageCode: string | null | undefined): Promise<Screen | null> {
  const [code, a, b] = data.split(':')
  // Après un réglage : liaisons relues, pour afficher l'état réellement enregistré.
  const reload = () => loadChatContext(ctx.bot, ctx.chatId, languageCode)
  switch (code) {
    case 'h':  return homeScreen(ctx)
    case 'lg':
      if (a) {
        await setLanguage(ctx, a)
        return homeScreen(await reload())
      }
      return languageScreen(ctx)
    case 'cl': return ctx.customer.length ? customerListScreen(ctx, a) : null
    case 'cd': return ctx.customer.length && a ? customerDetailScreen(ctx, a, b ?? '0') : null
    case 'vp': return ctx.vendor ? vendorPendingScreen(ctx, a) : null
    case 'vd': return ctx.vendor && a ? vendorDetailScreen(ctx, a, b ?? '0') : null
    case 'vs': return ctx.vendor ? vendorSummaryScreen(ctx, a) : null
    case 'vg': return ctx.vendor ? settingsScreen(ctx) : null
    case 'vz':
      if (!ctx.vendor || !a) return null
      await setPause(ctx, a)
      return settingsScreen(await reload())
    case 'vm':
      if (!ctx.vendor) return null
      await toggleMorning(ctx)
      return settingsScreen(await reload())
    default:   return null
  }
}

// ── Points d'entrée (webhook) ────────────────────────────────────────────────

async function send(bot: TelegramBot, chatId: string, screen: Screen): Promise<void> {
  const res = await sendTelegramMessage({ bot, chatId, text: screen.text, keyboard: screen.keyboard })
  if (!res.ok && res.blocked) await revokeChat(bot, chatId)
}

/** /menu, ou /start d'une conversation déjà reliée. */
export async function sendHome(bot: TelegramBot, chatId: string, telegramLanguageCode?: string | null): Promise<void> {
  await send(bot, chatId, homeScreen(await loadChatContext(bot, chatId, telegramLanguageCode)))
}

/**
 * Texte libre d'un vendeur (bot marchand) : recherche d'un numéro de commande
 * dans SA boutique. Renvoie false si la conversation n'a pas de liaison vendeur.
 */
export async function handleVendorSearch(chatId: string, text: string, telegramLanguageCode?: string | null): Promise<boolean> {
  const ctx = await loadChatContext('vendor', chatId, telegramLanguageCode)
  if (!ctx.vendor) return false

  const query = text.trim().replace(/^#/, '').slice(0, SEARCH_MAX)
  const claim = query
    ? await prisma.claim.findFirst({
        where:   { vendorId: ctx.vendor.vendorId, policyRejected: false, orderId: { equals: query, mode: 'insensitive' } },
        orderBy: { createdAt: 'desc' },
        select:  { id: true },
      })
    : null

  if (claim) {
    await send('vendor', chatId, await vendorDetailScreen(ctx, claim.id, null))
  } else {
    const t = BOT_TEXT[ctx.lang]
    await send('vendor', chatId, {
      text:     t.searchNone(esc(query)),
      keyboard: [[{ text: t.btnPending, callback: 'vp:0' }, { text: t.btnHome, callback: 'h' }]],
    })
  }
  return true
}

export interface TelegramCallbackQuery {
  id:       string
  from:     { id: number; language_code?: string }
  message?: { message_id: number; chat: { id: number; type: string } }
  data?:    string
}

/** Appui sur un bouton d'action. Répond toujours à Telegram (fin du chargement). */
export async function handleCallbackQuery(bot: TelegramBot, cb: TelegramCallbackQuery): Promise<void> {
  const msg = cb.message
  if (!msg || msg.chat.type !== 'private' || !cb.data || cb.data.length > 64) {
    return answerCallbackQuery(bot, cb.id)
  }

  const chatId = String(msg.chat.id)
  try {
    const ctx = await loadChatContext(bot, chatId, cb.from.language_code)

    // « Menu » sous une notification : nouveau message, la notification reste visible.
    if (cb.data === MENU_CALLBACK) {
      await markOpened(bot, chatId, msg.message_id).catch(() => undefined)
      await answerCallbackQuery(bot, cb.id)
      return send(bot, chatId, homeScreen(ctx))
    }

    const screen = await screenFor(ctx, cb.data, cb.from.language_code)
    await answerCallbackQuery(bot, cb.id, screen ? undefined : BOT_TEXT[ctx.lang].unavailable)
    if (!screen) return

    const res = await editTelegramMessage({ bot, chatId, messageId: msg.message_id, text: screen.text, keyboard: screen.keyboard })
    if (!res.ok && res.blocked) await revokeChat(bot, chatId)
  } catch (err) {
    log.error('telegram.callback_error', { bot, err: err instanceof Error ? err.name : 'unknown' })
    await answerCallbackQuery(bot, cb.id)
  }
}
