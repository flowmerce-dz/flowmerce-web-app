// lib/customer-lookup.ts — Flowmerce
//
// Lectures en base d'un client reconnu par son e-mail ou son téléphone, toutes
// écritures du numéro confondues (lib/phone.ts). Serveur uniquement.
//
// `PHONE_DIGITS` est l'expression des index `*_customerPhone_digits_idx` : la
// changer ici sans changer les index rend ces requêtes lentes, pas fausses.

import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { phoneDigitVariants, phoneIdentity } from '@/lib/phone'
import type { Refusal } from '@/lib/refusal-rules'

const PHONE_DIGITS = Prisma.sql`regexp_replace("customerPhone", '[^0-9]', '', 'g')`

export interface CustomerIdentity {
  email?: string | null
  phone?: string | null
}

/** Dossier d'un client : le nombre de ses réclamations. */
export interface ClaimRecord {
  id:            string
  customerEmail: string | null
  customerPhone: string | null
  totalClaims:   number
}

export type StoredRefusal = Refusal & { customerEmail: string | null; customerPhone: string | null }

type Contact = Pick<ClaimRecord, 'customerEmail' | 'customerPhone'>

export const contactOf = ({ email, phone }: CustomerIdentity): Contact => ({
  customerEmail: email?.trim().toLowerCase() || null,
  customerPhone: phone?.trim() || null,
})

/** Lignes portant un de ces numéros, donnés par leur clé (`phoneIdentity`). */
export const withPhone = (identities: readonly string[]): Prisma.Sql =>
  Prisma.sql`${PHONE_DIGITS} = ANY(${identities.flatMap(phoneDigitVariants)}::text[])`

/** Lignes d'un de ces contacts ; `null` si aucun n'est utilisable. */
function matching(contacts: readonly Contact[]): Prisma.Sql | null {
  const emails = [...new Set(contacts.flatMap((c) => c.customerEmail ?? []))]
  const phones = [...new Set(contacts.flatMap((c) => phoneIdentity(c.customerPhone) ?? []))]
  const either = [
    ...(emails.length > 0 ? [Prisma.sql`"customerEmail" = ANY(${emails}::text[])`] : []),
    ...(phones.length > 0 ? [withPhone(phones)] : []),
  ]
  return either.length > 0 ? Prisma.sql`(${Prisma.join(either, ' OR ')})` : null
}

const readRecords = async (db: Prisma.TransactionClient, contacts: readonly Contact[]): Promise<ClaimRecord[]> => {
  const where = matching(contacts)
  if (!where) return []
  return db.$queryRaw<ClaimRecord[]>`
    SELECT "id", "customerEmail", "customerPhone", "totalClaims"
    FROM "CustomerFraudRecord"
    WHERE ${where} AND "totalClaims" > 0
    ORDER BY "createdAt", "id"`
}

/**
 * Dossiers du client, du plus ancien au plus récent : par e-mail d'abord, à
 * défaut par téléphone. S'y ajoutent ceux du même numéro écrit autrement, créés
 * avant que les écritures soient rapprochées.
 *
 * Un dossier sans réclamation est ignoré : il vient d'un ancien refus, et
 * révélerait à une autre boutique qu'un refus non partagé existe.
 */
export async function findClaimRecords(db: Prisma.TransactionClient, contact: Contact): Promise<ClaimRecord[]> {
  const found   = await readRecords(db, [contact])
  const byEmail = contact.customerEmail ? found.filter((r) => r.customerEmail === contact.customerEmail) : []
  if (byEmail.length === 0) return found

  const known = new Set(byEmail.map((r) => phoneIdentity(r.customerPhone)).filter(Boolean))
  if (known.size === 0) return byEmail
  const samePhone = await readRecords(db, byEmail.map((r) => ({ customerEmail: null, customerPhone: r.customerPhone })))
  const ids = new Set(samePhone.map((r) => r.id))
  return [...samePhone, ...byEmail.filter((r) => !ids.has(r.id))]
}

/** Boutiques chez qui ces contacts ont fait une réclamation. */
export async function findClaimVendorIds(contacts: readonly Contact[]): Promise<string[]> {
  const where = matching(contacts)
  if (!where) return []
  const rows = await prisma.$queryRaw<{ vendorId: string }[]>`SELECT DISTINCT "vendorId" FROM "Claim" WHERE ${where}`
  return rows.map((r) => r.vendorId)
}

/** Refus de ces contacts que cette boutique a le droit de voir. */
export async function findVisibleRefusals(contacts: readonly Contact[], vendorId: string): Promise<Refusal[]> {
  const where = matching(contacts)
  if (!where) return []
  return prisma.$queryRaw<Refusal[]>`
    SELECT "id", "vendorId", "reasonCode"::text AS "reasonCode", "sharingConsent", "createdAt"
    FROM "RefusalReport"
    WHERE ${where} AND ("vendorId" = ${vendorId} OR "sharingConsent")`
}

/** Réclamations portant ce téléphone. */
export async function findClaimIdsByPhone(phone: string): Promise<string[]> {
  const where = matching([{ customerEmail: null, customerPhone: phone }])
  if (!where) return []
  const rows = await prisma.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Claim" WHERE ${where}`
  return rows.map((r) => r.id)
}

/**
 * Pour la suppression des refus expirés : tous les refus de ces contacts, et les
 * couples e-mail / téléphone qui relient ces contacts à d'autres.
 */
export async function findLinkedContacts(contacts: readonly Contact[]): Promise<{ refusals: StoredRefusal[]; links: Contact[] }> {
  const where = matching(contacts)
  if (!where) return { refusals: [], links: [] }
  const [refusals, links] = await Promise.all([
    prisma.$queryRaw<StoredRefusal[]>`
      SELECT "id", "vendorId", "reasonCode"::text AS "reasonCode", "sharingConsent", "createdAt", "customerEmail", "customerPhone"
      FROM "RefusalReport" WHERE ${where}`,
    prisma.$queryRaw<Contact[]>`
      SELECT "customerEmail", "customerPhone" FROM "CustomerFraudRecord" WHERE ${where}
      UNION
      SELECT "customerEmail", "customerPhone" FROM "Claim" WHERE ${where}`,
  ])
  return { refusals, links }
}
