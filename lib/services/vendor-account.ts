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

export const BCRYPT_ROUNDS = 12

export const vendorAccountSchema = z.object({
  name:        z.string().trim().min(2),
  email:       z.string().trim().email(),
  companyName: z.string().trim().min(2),
  phone:       z.string().trim().min(8),
  address:     z.string().trim().min(3),
  website:     z.preprocess(
    (val) => (val === '' ? undefined : val),
    z.string().url().optional(),
  ),
  // Tableau de catégories choisies à l'inscription
  categories:  z.array(z.string()).min(1, 'Sélectionnez au moins une catégorie'),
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
  data: VendorAccountInput,
  passwordHash: string,
  db: Db = prisma,
) {
  const existing = await db.user.findUnique({ where: { email: data.email } })
  if (existing) throw new EmailAlreadyUsedError()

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
          // Stocker les catégories choisies à l'inscription
          // Elles seront disponibles dans la page de politique de retours
          vendorCategories: data.categories,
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
