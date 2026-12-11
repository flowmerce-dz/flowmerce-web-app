// lib/telegram/notify.ts — Flowmerce
//
// Notifications de réclamation sur Telegram : nouvelle réclamation (bot
// marchand) et décision (bot client). Au mieux : rien ici ne lève, la
// réclamation et les autres canaux n'en dépendent jamais.
//
// Côté client (bot client) :
//   · en rejoignant le bot : la décision si elle est déjà prise (refus
//     d'office, décision automatique du modèle, marchand rapide), sinon un
//     message de bienvenue avec le statut de sa demande ;
//   · ensuite : le passage « en cours d'examen » par le marchand, puis la
//     décision finale.
//
// Chaque envoi laisse une ligne dans le journal des notifications. Une
// conversation qui a bloqué le bot est désactivée au premier échec.

import type { ClaimNotificationKind, ClaimNotificationRecipient } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { env } from '@/lib/env'
import { isVendorDecision, type ClaimTypeValue, type VendorDecision } from '@/lib/constants'
import { extractReturnReason } from '@/lib/services/product-returns'
import { logNotification } from '@/lib/services/notification-log'
import { isTelegramConfigured, sendTelegramMessage, type TelegramBot } from './client'
import { customerRecipients, revokeChat, telegramChatHash, touchLinks, vendorRecipients } from './links'
import {
  customerDecisionMessage,
  customerStatusMessage,
  vendorNewClaimMessage,
  type BuiltMessage,
} from './messages'

export function appUrl(path: string): string {
  return `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')}${path}`
}

async function deliver(
  bot: TelegramBot,
  links: { id: string; chatId: string }[],
  message: BuiltMessage,
  ctx: { claimId: string; kind: ClaimNotificationKind; recipient: ClaimNotificationRecipient },
): Promise<void> {
  const delivered: string[] = []
  for (const link of links) {
    const res = await sendTelegramMessage({ bot, chatId: link.chatId, ...message })
    if (res.ok) delivered.push(link.id)
    else if (res.blocked) await revokeChat(bot, link.chatId).catch(() => 0)
    await logNotification({
      ...ctx,
      channel:           'TELEGRAM',
      telegramChatHash:  telegramChatHash(link.chatId),
      ok:                res.ok,
      providerMessageId: res.ok ? res.messageId : null,
      error:             res.ok ? null : res.error,
    })
  }
  await touchLinks(delivered).catch(() => undefined)
}

const CLAIM_SELECT = {
  id: true, vendorId: true, orderId: true, customerName: true, customerEmail: true,
  customerPhone: true, productName: true, type: true, status: true, aiDecision: true,
  aiScore: true, description: true, mlInput: true, prediction: true, createdAt: true,
  policyRejected: true,
  vendor: { select: { companyName: true } },
} as const

/**
 * Nouvelle réclamation, envoyée APRÈS l'analyse du modèle pour inclure sa
 * recommandation. Pas d'envoi pour un refus d'office (masqué au vendeur).
 */
export async function telegramNotifyVendorNewClaim(
  claimId: string,
  opts: { autoApplied?: boolean } = {},
): Promise<void> {
  if (!isTelegramConfigured('vendor')) return
  try {
    const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: CLAIM_SELECT })
    if (!claim || claim.policyRejected) return

    const links = await vendorRecipients(claim.vendorId)
    if (links.length === 0) return

    await deliver(
      'vendor',
      links,
      vendorNewClaimMessage({
        claimUrl:     appUrl(`/dashboard/claims/${claim.id}`),
        shop:         claim.vendor.companyName,
        orderId:      claim.orderId,
        customerName: claim.customerName,
        productName:  claim.productName,
        returnReason: extractReturnReason(claim.mlInput, claim.description),
        type:         claim.type as ClaimTypeValue | null,
        aiDecision:   isVendorDecision(claim.aiDecision) ? claim.aiDecision : null,
        aiScore:      claim.aiScore,
        autoApplied:  opts.autoApplied ?? false,
        createdAt:    claim.createdAt,
      }),
      { claimId: claim.id, kind: 'NEW_CLAIM', recipient: 'VENDOR' },
    )
  } catch (err) {
    log.error('telegram.vendor_notification_error', { claimId, err: err instanceof Error ? err.name : 'unknown' })
  }
}

/** Note du marchand jointe à la décision, telle que l'enregistre PATCH /api/claims/[claimId]. */
function decisionNote(prediction: unknown): string | null {
  if (!prediction || typeof prediction !== 'object') return null
  const p = prediction as { vendorNote?: unknown; override?: { note?: unknown } }
  if (typeof p.vendorNote === 'string' && p.vendorNote.trim()) return p.vendorNote
  if (typeof p.override?.note === 'string' && p.override.note.trim()) return p.override.note
  return null
}

/**
 * Le client vient de rejoindre le bot client :
 *   · réclamation déjà tranchée → la décision (partie avant la liaison, sans
 *     lui), sauf si cette conversation l'a déjà reçue (décision tombée
 *     pendant la liaison) ;
 *   · sinon → bienvenue avec le statut de sa demande.
 */
export async function telegramWelcomeCustomer(
  link: { id: string; chatId: string; claimId: string | null },
): Promise<void> {
  if (!link.claimId || !isTelegramConfigured('customer')) return
  try {
    const claim = await prisma.claim.findUnique({
      where:  { id: link.claimId },
      select: {
        id: true, status: true, aiDecision: true, customerName: true, orderId: true, prediction: true,
        vendor: { select: { companyName: true } },
      },
    })
    if (!claim) return

    if (claim.status === 'PENDING' || claim.status === 'IN_PROGRESS') {
      await deliver(
        'customer',
        [link],
        customerStatusMessage({
          shop:         claim.vendor.companyName,
          orderId:      claim.orderId,
          customerName: claim.customerName,
          status:       claim.status,
          welcome:      true,
        }),
        { claimId: claim.id, kind: 'CLAIM_RECEIVED', recipient: 'CUSTOMER' },
      )
      return
    }
    if (claim.status !== 'APPROVED' && claim.status !== 'REJECTED') return

    const already = await prisma.claimNotificationLog.findFirst({
      where:  {
        claimId:          claim.id,
        channel:          'TELEGRAM',
        kind:             'DECISION',
        status:           'SENT',
        telegramChatHash: telegramChatHash(link.chatId),
      },
      select: { id: true },
    })
    if (already) return

    await deliver(
      'customer',
      [link],
      customerDecisionMessage({
        shop:         claim.vendor.companyName,
        orderId:      claim.orderId,
        customerName: claim.customerName,
        status:       claim.status,
        decision:     isVendorDecision(claim.aiDecision) ? claim.aiDecision : null,
        note:         decisionNote(claim.prediction),
      }),
      { claimId: claim.id, kind: 'DECISION', recipient: 'CUSTOMER' },
    )
  } catch (err) {
    log.error('telegram.customer_welcome_error', { err: err instanceof Error ? err.name : 'unknown' })
  }
}

/** Le marchand a passé la réclamation « en cours d'examen » : conversations reliées. */
export async function telegramNotifyCustomerStatus(p: {
  claimId:      string
  customerName: string
  orderId:      string
  status:       'IN_PROGRESS'
}): Promise<void> {
  if (!isTelegramConfigured('customer')) return
  try {
    const links = await customerRecipients({ id: p.claimId })
    if (links.length === 0) return

    const claim = await prisma.claim.findUnique({
      where:  { id: p.claimId },
      select: { vendor: { select: { companyName: true } } },
    })

    await deliver(
      'customer',
      links,
      customerStatusMessage({
        shop:         claim?.vendor.companyName ?? null,
        orderId:      p.orderId,
        customerName: p.customerName,
        status:       p.status,
      }),
      { claimId: p.claimId, kind: 'CLAIM_RECEIVED', recipient: 'CUSTOMER' },
    )
  } catch (err) {
    log.error('telegram.customer_status_error', { claimId: p.claimId, err: err instanceof Error ? err.name : 'unknown' })
  }
}

export interface TelegramDecisionPayload {
  claimId:       string
  customerName:  string
  orderId:       string
  status:        'APPROVED' | 'REJECTED'
  decision?:     VendorDecision | null
  note?:         string | null
}

export async function telegramNotifyCustomerDecision(p: TelegramDecisionPayload): Promise<void> {
  if (!isTelegramConfigured('customer')) return
  try {
    const links = await customerRecipients({ id: p.claimId })
    if (links.length === 0) return

    const claim = await prisma.claim.findUnique({
      where:  { id: p.claimId },
      select: { vendor: { select: { companyName: true } } },
    })

    await deliver(
      'customer',
      links,
      customerDecisionMessage({
        shop:         claim?.vendor.companyName ?? null,
        orderId:      p.orderId,
        customerName: p.customerName,
        status:       p.status,
        decision:     p.decision ?? null,
        note:         p.note ?? null,
      }),
      { claimId: p.claimId, kind: 'DECISION', recipient: 'CUSTOMER' },
    )
  } catch (err) {
    log.error('telegram.customer_notification_error', { claimId: p.claimId, err: err instanceof Error ? err.name : 'unknown' })
  }
}

// ── Opérations logistiques ───────────────────────────────────────────────────

/** Client : opération logistique créée ou terminée, aux conversations reliées. */
export async function telegramNotifyCustomerLogistics(claimId: string, message: BuiltMessage): Promise<void> {
  if (!isTelegramConfigured('customer')) return
  try {
    const links = await customerRecipients({ id: claimId })
    if (links.length === 0) return
    await deliver('customer', links, message, { claimId, kind: 'LOGISTICS', recipient: 'CUSTOMER' })
  } catch (err) {
    log.error('telegram.customer_logistics_error', { claimId, err: err instanceof Error ? err.name : 'unknown' })
  }
}

/** Marchand : échec d'une opération logistique, à ses conversations actives. */
export async function telegramNotifyVendorLogistics(vendorId: string, claimId: string, message: BuiltMessage): Promise<void> {
  if (!isTelegramConfigured('vendor')) return
  try {
    const links = await vendorRecipients(vendorId)
    if (links.length === 0) return
    await deliver('vendor', links, message, { claimId, kind: 'LOGISTICS', recipient: 'VENDOR' })
  } catch (err) {
    log.error('telegram.vendor_logistics_error', { claimId, err: err instanceof Error ? err.name : 'unknown' })
  }
}
