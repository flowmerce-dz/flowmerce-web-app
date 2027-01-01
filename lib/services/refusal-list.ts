// lib/services/refusal-list.ts — Flowmerce
//
// Refus signalés par une boutique, pour sa page /dashboard/refusals. Lecture
// seule, toujours filtrée en base sur son vendorId. Ne lit que ce que la page
// affiche : ni accord de partage, ni score, ni rien d'une autre boutique.
//
// Sert aussi au signalement depuis la page, pour repérer un double envoi.

import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { withPhone } from '@/lib/customer-lookup'
import { phoneDigitVariants, phoneIdentity } from '@/lib/phone'
import type { RefusalReason } from '@/lib/refusal-rules'

const MAX_SEARCH = 200
/** Au-delà, un autre refus du même client est compté comme un autre colis. */
const SAME_PARCEL_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

export interface RefusalQuery {
  q?:   string
  page: number
}

export interface ListedRefusal {
  orderId:    string
  /** Téléphone, à défaut e-mail. */
  contact:    string | null
  reasonCode: RefusalReason
  createdAt:  Date
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export function parseRefusalQuery(params: Record<string, string | string[] | undefined>): RefusalQuery {
  // PostgreSQL refuse le caractère nul dans un texte.
  const q    = first(params.q)?.replaceAll('\0', '').trim()
  const page = Number(first(params.page))
  return {
    q:    q && q.length <= MAX_SEARCH ? q : undefined,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  }
}

/**
 * Recherche sans lettre : un téléphone ou un numéro de commande. Les deux sont
 * comparés par leur clé (`phoneIdentity`), ponctuation ignorée : toutes les
 * écritures d'un numéro donnent donc exactement les mêmes lignes. Sinon, texte
 * contenu dans le numéro de commande.
 */
function matchesSearch(q: string): Prisma.Sql {
  const identity = /\p{L}/u.test(q) ? null : phoneIdentity(q)
  if (!identity) return Prisma.sql`strpos(lower("orderId"), lower(${q})) > 0`

  const inOrder = phoneDigitVariants(identity).map((digits) => `%${digits}%`)
  return Prisma.sql`(${withPhone([identity])}
    OR regexp_replace("orderId", '[^0-9A-Za-z]', '', 'g') LIKE ANY(${inOrder}::text[]))`
}

/** Une page de refus, du plus récent au plus ancien. Page hors bornes : la dernière. */
export async function listVendorRefusals(
  vendorId: string,
  query:    RefusalQuery,
  pageSize: number,
): Promise<{ refusals: ListedRefusal[]; total: number; page: number }> {
  const where = query.q
    ? Prisma.sql`"vendorId" = ${vendorId} AND ${matchesSearch(query.q)}`
    : Prisma.sql`"vendorId" = ${vendorId}`

  const [{ total }] = await prisma.$queryRaw<{ total: number }[]>`
    SELECT COUNT(*)::int AS "total" FROM "RefusalReport" WHERE ${where}`
  const page = Math.min(query.page, Math.max(1, Math.ceil(total / pageSize)))
  if (total === 0) return { refusals: [], total, page }

  const refusals = await prisma.$queryRaw<ListedRefusal[]>`
    SELECT "orderId", COALESCE(NULLIF("customerPhone", ''), "customerEmail") AS "contact",
           "reasonCode"::text AS "reasonCode", "createdAt"
    FROM "RefusalReport"
    WHERE ${where}
    ORDER BY "createdAt" DESC, "id" DESC
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`

  return { refusals, total, page }
}

export type RecentRefusal = Pick<ListedRefusal, 'orderId' | 'createdAt'>

/**
 * Autres commandes signalées par cette boutique pour ce téléphone, toutes
 * écritures confondues, dans les 30 derniers jours : peut-être le même colis sous
 * un autre numéro. Du plus récent au plus ancien.
 */
export async function findRecentRefusals(
  vendorId: string,
  phone:    string,
  orderId:  string,
  now:      Date = new Date(),
): Promise<RecentRefusal[]> {
  const identity = phoneIdentity(phone)
  if (!identity) return []
  // Colonne sans fuseau, que Prisma lit et écrit en UTC.
  const since = new Date(now.getTime() - SAME_PARCEL_DAYS * DAY_MS).toISOString()
  return prisma.$queryRaw<RecentRefusal[]>`
    SELECT "orderId", "createdAt"
    FROM "RefusalReport"
    WHERE "vendorId" = ${vendorId} AND "orderId" <> ${orderId} AND ${withPhone([identity])}
      AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
    ORDER BY "createdAt" DESC, "id" DESC`
}
