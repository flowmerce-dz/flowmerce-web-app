import { prisma } from './prisma'

/**
 * Compte une tentative pour `key` : vrai s'il en restait une dans la fenêtre en
 * cours. Une tentative refusée n'est ni comptée ni prolongée ; en cas d'erreur
 * de la base, elle est refusée.
 *
 * Une seule requête : PostgreSQL verrouille la ligne de la clé, donc des appels
 * simultanés sont comptés l'un après l'autre. La transaction Serializable
 * d'avant échouait dans ce cas, et refusait des appels permis, même pour des
 * clés différentes.
 *
 * `resetAt` est une colonne sans fuseau que Prisma lit et écrit en UTC : les
 * dates sont converties de même, quel que soit le fuseau de la connexion.
 *
 * Après tout changement de cette requête, lancer
 * __tests__/integration/rate-limit.db.test.ts : les autres tests ne comptent pas.
 */
export async function checkRateLimit(
  key: string,
  maxAttempts = 3,
  windowMs = 60 * 60 * 1000,
): Promise<boolean> {
  const now     = new Date()
  const nowIso  = now.toISOString()
  const resetAt = new Date(now.getTime() + windowMs).toISOString()

  try {
    const counted = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "ReturnRateLimit" AS current ("id", "key", "count", "resetAt")
      VALUES (${crypto.randomUUID()}, ${key}, 1, ${resetAt}::timestamptz AT TIME ZONE 'UTC')
      ON CONFLICT ("key") DO UPDATE SET
        "count"   = CASE WHEN current."resetAt" < ${nowIso}::timestamptz AT TIME ZONE 'UTC'
                         THEN 1 ELSE current."count" + 1 END,
        "resetAt" = CASE WHEN current."resetAt" < ${nowIso}::timestamptz AT TIME ZONE 'UTC'
                         THEN excluded."resetAt" ELSE current."resetAt" END
      WHERE current."resetAt" < ${nowIso}::timestamptz AT TIME ZONE 'UTC'
         OR current."count" < ${maxAttempts}
      RETURNING "count"`

    return counted.length > 0
  } catch {
    return false
  }
}
