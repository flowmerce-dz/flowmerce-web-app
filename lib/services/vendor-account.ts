// lib/services/vendor-account.ts
//
// Création d'un compte marchand : un User (rôle VENDOR) et son Vendor
// (statut PENDING), en une seule écriture.
//
// Logique extraite de l'inscription publique (app/api/vendors/register), fermée
// depuis la liste d'attente, pour être réutilisée telle quelle par la création
// de compte côté administrateur.

import { randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { VendorCategory } from '@/lib/constants'
import { nextFreePublicSlug } from '@/lib/services/public-slug'

export const BCRYPT_ROUNDS = 12

/** Site web facultatif : vide → absent ; seuls http:// et https:// sont acceptés. */
export const websiteSchema = z.preprocess(
  (val) => {
    if (val === null) return undefined
    if (typeof val !== 'string') return val
    return val.trim() === '' ? undefined : val.trim()
  },
  z
    .string()
    .url('Adresse web invalide.')
    .refine((url) => /^https?:\/\//i.test(url), 'L’adresse doit commencer par http:// ou https://.')
    .optional(),
)

/**
 * Informations de boutique, mêmes règles à la création du compte (admin) et
 * dans le profil du marchand.
 */
export const vendorShopSchema = z.object({
  companyName: z.string().trim().min(2, '2 caractères minimum.'),
  phone:       z.string().trim().min(8, '8 caractères minimum.'),
  address:     z.string().trim().min(3, '3 caractères minimum.'),
  website:     websiteSchema,
})

// Les catégories n'en font plus partie : le marchand les choisit en activant
// son compte (app/invite/[token]). Une clé `categories` envoyée est ignorée.
export const vendorAccountSchema = vendorShopSchema.extend({
  name:  z.string().trim().min(2, '2 caractères minimum.'),
  email: z.string().trim().email('Adresse email invalide.'),
})

export type VendorAccountInput = z.infer<typeof vendorAccountSchema>

export class EmailAlreadyUsedError extends Error {
  constructor() {
    super('Cet email est déjà utilisé')
    this.name = 'EmailAlreadyUsedError'
  }
}

type Db = PrismaClient | Prisma.TransactionClient

/**
 * Crée le User et son Vendor. `passwordHash` est déjà haché par l'appelant.
 * Lève `EmailAlreadyUsedError` si l'adresse appartient déjà à un compte.
 */
export async function createVendorAccount(
  data: VendorAccountInput & { categories?: VendorCategory[] },
  passwordHash: string,
  db: Db = prisma,
) {
  const existing = await db.user.findUnique({ where: { email: data.email } })
  if (existing) throw new EmailAlreadyUsedError()

  // Lien public du portail de retour (`/r/<slug>`), attribué une fois pour toutes.
  const publicSlug = await nextFreePublicSlug(db, data.companyName)

  return db.user.create({
    data: {
      name:     data.name,
      email:    data.email,
      password: passwordHash,
      role:     'VENDOR',
      vendor: {
        create: {
          companyName: data.companyName,
          phone:       data.phone,
          address:     data.address,
          website:     data.website || null,
          status:      'PENDING',
          publicSlug,
          // Vide pour un compte créé par l'admin : le marchand les choisit à
          // l'activation. Fournies seulement par l'inscription publique (fermée).
          vendorCategories: data.categories ?? [],
        },
      },
    },
  })
}

/**
 * Hash d'un secret aléatoire jamais communiqué : `User.password` est
 * obligatoire, mais un compte créé par un administrateur n'a pas de mot de
 * passe tant que le marchand n'a pas accepté son invitation. Aucune saisie ne
 * peut correspondre à ce hash, la connexion est donc impossible d'ici là.
 */
export function unusablePasswordHash(): Promise<string> {
  return bcrypt.hash(randomBytes(32).toString('hex'), BCRYPT_ROUNDS)
}
