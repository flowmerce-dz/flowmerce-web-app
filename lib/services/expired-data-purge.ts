// lib/services/expired-data-purge.ts — Flowmerce
//
// Suppression des données temporaires expirées qui contiennent des données du
// client : sessions de retour, codes et sessions de /mes-retours, compteurs de
// limite (leur clé porte une IP, un e-mail ou un n° de commande). Appelée chaque
// jour par /api/cron/delivery-polling. Ces lignes ne servent déjà plus : un
// passage manqué ne change rien.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'

const DAY_MS = 24 * 60 * 60 * 1000

/** Plus long : un refus à la livraison se vérifie avec la session (refusal-report). */
export const RETURN_SESSION_GRACE_MS = 30 * DAY_MS
export const SHORT_GRACE_MS          = DAY_MS

/** Lignes supprimées par table ; `null` : suppression en échec, refaite demain. */
export type ExpiredDataPurge = Record<
  'returnSessions' | 'accessCodes' | 'customerSessions' | 'rateLimits',
  number | null
>

/** Ne lève jamais : chaque table est indépendante des autres. */
export async function purgeExpiredData(now: Date = new Date()): Promise<ExpiredDataPurge> {
  const expired = { lt: new Date(now.getTime() - SHORT_GRACE_MS) }

  const purge = async (table: keyof ExpiredDataPurge, run: () => Promise<{ count: number }>) => {
    try {
      return (await run()).count
    } catch (err) {
      // Nom de l'erreur seulement : son message peut citer la requête.
      log.error('expired_data.purge_error', { table, err: err instanceof Error ? err.name : 'unknown' })
      return null
    }
  }

  return {
    returnSessions: await purge('returnSessions', () => prisma.returnSession.deleteMany({
      where: { expiresAt: { lt: new Date(now.getTime() - RETURN_SESSION_GRACE_MS) } },
    })),
    accessCodes:      await purge('accessCodes', () => prisma.customerAccessCode.deleteMany({ where: { expiresAt: expired } })),
    customerSessions: await purge('customerSessions', () => prisma.customerSession.deleteMany({ where: { expiresAt: expired } })),
    rateLimits:       await purge('rateLimits', () => prisma.returnRateLimit.deleteMany({ where: { resetAt: expired } })),
  }
}
