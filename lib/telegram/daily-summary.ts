// lib/telegram/daily-summary.ts — Flowmerce
//
// Résumé du matin (9 h, heure d'Alger) envoyé aux vendeurs par le bot marchand :
// réclamations de la veille et réclamations encore en attente.
//
//   · désactivable par le vendeur (⚙️ Réglages dans le bot, ou la page
//     Notifications du tableau de bord) ;
//   · rien n'est envoyé quand il n'y a rien à dire (aucune réclamation hier,
//     aucune en attente) ;
//   · un seul envoi par conversation et par jour, même si la tâche est
//     relancée : le jour est réservé en base AVANT l'envoi ;
//   · la pause (⏸) ne coupe pas le résumé : elle ne vise que le flux des
//     nouvelles réclamations ;
//   · pas de ligne dans le journal des notifications : il est rattaché à une
//     réclamation, le résumé n'en concerne aucune en particulier.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { isTelegramConfigured, sendTelegramMessage } from './client'
import { revokeChat } from './links'
import { vendorDailySummaryMessage } from './messages'
import { algiersDayKey, algiersMidnight, vendorPendingCount, vendorStats } from './stats'

const DAY_MS    = 86_400_000
const BATCH_MAX = 500

export interface DailySummaryReport {
  considered: number
  sent:       number
  skipped:    number
  failed:     number
}

export async function sendDailySummaries(now = new Date()): Promise<DailySummaryReport> {
  const report: DailySummaryReport = { considered: 0, sent: 0, skipped: 0, failed: 0 }
  if (!isTelegramConfigured('vendor')) return report

  const today     = algiersDayKey(now)
  const dayEnd    = algiersMidnight(now)
  const dayStart  = new Date(dayEnd.getTime() - DAY_MS)
  const yesterday = algiersDayKey(dayStart)

  const links = await prisma.telegramLink.findMany({
    where: {
      role:         'VENDOR',
      revokedAt:    null,
      dailySummary: true,
      vendorId:     { not: null },
      OR:           [{ lastSummaryOn: null }, { lastSummaryOn: { not: today } }],
    },
    select:  { id: true, chatId: true, vendorId: true, vendor: { select: { companyName: true } } },
    orderBy: { createdAt: 'asc' },
    take:    BATCH_MAX,
  })

  // Une boutique peut avoir plusieurs conversations : chiffres calculés une fois.
  const cache = new Map<string, { received: number; approved: number; rejected: number; pending: number }>()
  const seenChats = new Set<string>()

  for (const link of links) {
    report.considered++
    const vendorId = link.vendorId!

    // Réservation du jour : une relance de la tâche ne renvoie rien.
    const reserved = await prisma.telegramLink.updateMany({
      where: { id: link.id, OR: [{ lastSummaryOn: null }, { lastSummaryOn: { not: today } }] },
      data:  { lastSummaryOn: today },
    })
    if (reserved.count !== 1 || seenChats.has(`${link.chatId}:${vendorId}`)) {
      report.skipped++
      continue
    }
    seenChats.add(`${link.chatId}:${vendorId}`)

    try {
      let figures = cache.get(vendorId)
      if (!figures) {
        const [stats, pending] = await Promise.all([
          vendorStats(vendorId, dayStart, dayEnd),
          vendorPendingCount(vendorId),
        ])
        figures = { received: stats.received, approved: stats.approved, rejected: stats.rejected, pending }
        cache.set(vendorId, figures)
      }

      if (figures.received === 0 && figures.pending === 0) {
        report.skipped++
        continue
      }

      const res = await sendTelegramMessage({
        bot:    'vendor',
        chatId: link.chatId,
        ...vendorDailySummaryMessage({ shop: link.vendor?.companyName ?? null, day: yesterday, ...figures }),
      })
      if (res.ok) report.sent++
      else {
        report.failed++
        if (res.blocked) await revokeChat('vendor', link.chatId)
      }
    } catch (err) {
      report.failed++
      log.error('telegram.daily_summary_error', { linkId: link.id, err: err instanceof Error ? err.name : 'unknown' })
    }
  }

  log.info('telegram.daily_summary_done', { day: today, ...report })
  return report
}
