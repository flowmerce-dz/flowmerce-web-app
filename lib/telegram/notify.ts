// lib/telegram/notify.ts — Flowmerce
//
// Notifications de réclamation sur Telegram : nouvelle réclamation (vendeur),
// réclamation reçue et décision (client). Au mieux : rien ici ne lève, la
// réclamation et les autres canaux n'en dépendent jamais.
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
import { isTelegramConfigured, sendTelegramMessage } from './client'
import { customerRecipients, revokeChat, telegramChatHash, touchLinks, vendorRecipients } from './links'
import {
  customerClaimReceivedMessage,
  customerDecisionMessage,
  vendorNewClaimMessage,
  type BuiltMessage,
} from './messages'

export function appUrl(path: string): string {
  return `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')}${path}`
}

async function deliver(
  links: { id: string; chatId: string }[],
  message: BuiltMessage,
  ctx: { claimId: string; kind: ClaimNotificationKind; recipient: ClaimNotificationRecipient },
): Promise<void> {
  const delivered: string[] = []
  for (const link of links) {
    const res = await sendTelegramMessage({ chatId: link.chatId, ...message })
    if (res.ok) delivered.push(link.id)
    else if (res.blocked) await revokeChat(link.chatId).catch(() => 0)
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

function overrideNote(prediction: unknown): string | null {
  const note = (prediction as { override?: { note?: unknown } } | null)?.override?.note
  return typeof note === 'string' && note.trim() !== '' ? note.trim() : null
}

/**
 * Nouvelle réclamation, envoyée APRÈS l'analyse du modèle pour inclure sa
 * recommandation. Pas d'envoi pour un refus d'office (masqué au vendeur).
 */
export async function telegramNotifyVendorNewClaim(
  claimId: string,
  opts: { autoApplied?: boolean } = {},
): Promise<void> {
  if (!isTelegramConfigured()) return
  try {
    const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: CLAIM_SELECT })
    if (!claim || claim.policyRejected) return

    const links = await vendorRecipients(claim.vendorId)
    if (links.length === 0) return

    await deliver(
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

export interface TelegramDecisionPayload {
  claimId:       string
  customerName:  string
  orderId:       string
  status:        'APPROVED' | 'REJECTED'
  decision?:     VendorDecision | null
  note?:         string | null
}

export async function telegramNotifyCustomerDecision(p: TelegramDecisionPayload): Promise<void> {
  if (!isTelegramConfigured()) return
  try {
    const links = await customerRecipients({ id: p.claimId })
    if (links.length === 0) return

    const claim = await prisma.claim.findUnique({
      where:  { id: p.claimId },
      select: { vendor: { select: { companyName: true } } },
    })

    await deliver(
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

/**
 * Juste après une liaison depuis le formulaire : « réclamation reçue », puis
 * la décision si elle est déjà rendue (décision automatique du modèle).
 */
export async function telegramSendClaimReceived(link: { id: string; chatId: string }, claimId: string): Promise<void> {
  const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: CLAIM_SELECT })
  if (!claim) return

  await deliver(
    [link],
    customerClaimReceivedMessage({
      shop:         claim.vendor.companyName,
      orderId:      claim.orderId,
      customerName: claim.customerName,
      productName:  claim.productName,
      returnReason: extractReturnReason(claim.mlInput, claim.description),
      type:         claim.type as ClaimTypeValue | null,
    }),
    { claimId: claim.id, kind: 'CLAIM_RECEIVED', recipient: 'CUSTOMER' },
  )

  if (claim.status === 'APPROVED' || claim.status === 'REJECTED') {
    await deliver(
      [link],
      customerDecisionMessage({
        shop:         claim.vendor.companyName,
        orderId:      claim.orderId,
        customerName: claim.customerName,
        status:       claim.status,
        decision:     isVendorDecision(claim.aiDecision) ? claim.aiDecision : null,
        note:         overrideNote(claim.prediction),
      }),
      { claimId: claim.id, kind: 'DECISION', recipient: 'CUSTOMER' },
    )
  }
}
