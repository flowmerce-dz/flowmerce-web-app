// lib/services/public-slug.ts — Flowmerce
//
// Identifiant public d'un marchand dans l'URL du portail de retour sans
// compte (`/r/<publicSlug>`). Serveur uniquement.
//
// Règle (la même que le remplissage des comptes existants, migration
// 20261215180000_public_return_portal) :
//   · base : `slugify(companyName)`, 60 caractères au plus, sans tiret final ;
//     vide (nom sans lettre latine, ex. en arabe) : « boutique » ;
//   · doublon : suffixe -2, -3… jusqu'au premier libre.
//
// Le slug est attribué une fois, à la création du compte, et n'est plus jamais
// modifié : un lien déjà diffusé par le marchand doit rester valable, même s'il
// renomme sa boutique. Il n'est pas éditable depuis le profil.

import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { slugify } from '@/lib/services/return-form-builder'

type Db = PrismaClient | Prisma.TransactionClient

const MAX_BASE_LENGTH = 60
const FALLBACK_BASE   = 'boutique'
/** Garde-fou : au-delà, un suffixe aléatoire court évite une boucle sans fin. */
const MAX_NUMBERED    = 1000

/** Base du slug d'un nom de boutique (sans suffixe de doublon). */
export function publicSlugBase(companyName: string): string {
  const base = slugify(companyName).slice(0, MAX_BASE_LENGTH).replace(/-+$/, '')
  return base || FALLBACK_BASE
}

/** Forme d'un slug public valide : ce que `publicSlugBase` et ses suffixes produisent. */
export function isPublicSlugShape(value: string): boolean {
  return value.length > 0 && value.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
}

/**
 * Premier slug libre pour ce nom. Les slugs déjà pris qui commencent par la
 * base sont lus en une requête. Une course entre deux créations simultanées du
 * même nom reste possible : la contrainte unique la refuse alors (l'appelant
 * reçoit l'erreur, rien n'est créé).
 */
export async function nextFreePublicSlug(db: Db, companyName: string): Promise<string> {
  const base  = publicSlugBase(companyName)
  const taken = new Set(
    (await db.vendor.findMany({
      where:  { publicSlug: { startsWith: base } },
      select: { publicSlug: true },
    })).map((v) => v.publicSlug),
  )
  if (!taken.has(base)) return base
  for (let n = 2; n <= MAX_NUMBERED; n++) {
    const candidate = `${base}-${n}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * Slug du marchand, attribué s'il n'en a pas encore : compte créé entre la
 * migration et le déploiement du code qui l'attribue à la création. Un slug
 * existant n'est jamais modifié (`publicSlug: null` dans la condition).
 * Renvoie null si le marchand n'existe pas.
 */
export async function ensureVendorPublicSlug(vendorId: string): Promise<string | null> {
  const vendor = await prisma.vendor.findUnique({
    where:  { id: vendorId },
    select: { publicSlug: true, companyName: true },
  })
  if (!vendor) return null
  if (vendor.publicSlug) return vendor.publicSlug

  const slug = await nextFreePublicSlug(prisma, vendor.companyName)
  try {
    await prisma.vendor.updateMany({ where: { id: vendorId, publicSlug: null }, data: { publicSlug: slug } })
  } catch {
    // Slug pris entre la lecture et l'écriture : la prochaine visite réessaie.
  }
  const after = await prisma.vendor.findUnique({ where: { id: vendorId }, select: { publicSlug: true } })
  return after?.publicSlug ?? null
}
