// lib/services/notification-log.ts — Flowmerce
//
// Journal des notifications : une ligne par envoi tenté (e-mail, WhatsApp,
// Telegram), affiché sur la fiche de la réclamation.
//
// Aucune donnée personnelle : ni adresse, ni numéro, ni contenu. Au mieux :
// une écriture ratée est journalisée et n'empêche jamais l'envoi.

import type {
  ClaimNotificationChannel,
  ClaimNotificationKind,
  ClaimNotificationRecipient,
} from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'

export interface NotificationLogEntry {
  claimId:            string | null | undefined
  channel:            ClaimNotificationChannel
  kind:               ClaimNotificationKind
  recipient:          ClaimNotificationRecipient
  ok:                 boolean
  providerMessageId?: string | null
  error?:             string | null
  /** Telegram : empreinte de la conversation (lib/telegram/links.ts). */
  telegramChatHash?:  string | null
}

/** Codes d'erreur courts : jamais de texte libre qui pourrait citer un contact. */
function shortError(error: string | null | undefined): string | null {
  if (!error) return null
  const code = error.split(':')[0]?.trim() ?? ''
  return /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : 'error'
}

export async function logNotification(e: NotificationLogEntry): Promise<void> {
  if (!e.claimId) return
  try {
    await prisma.claimNotificationLog.create({
      data: {
        claimId:           e.claimId,
        channel:           e.channel,
        kind:              e.kind,
        recipient:         e.recipient,
        status:            e.ok ? 'SENT' : 'FAILED',
        providerMessageId: e.ok ? (e.providerMessageId ?? null) : null,
        error:             e.ok ? null : shortError(e.error),
        telegramChatHash:  e.telegramChatHash ?? null,
      },
    })
  } catch (err) {
    log.error('notification_log.write_error', { err: err instanceof Error ? err.name : 'unknown' })
  }
}

export async function listClaimNotifications(claimId: string) {
  return prisma.claimNotificationLog.findMany({
    where:   { claimId },
    orderBy: { createdAt: 'desc' },
    take:    50,
    select:  { id: true, channel: true, kind: true, recipient: true, status: true, error: true, openedAt: true, createdAt: true },
  })
}
