// lib/services/vendor-profile.ts
//
// Informations de boutique et catégories modifiables par le marchand
// (/dashboard/profile), et l'invariant qui les relie à sa politique de retour :
// `ReturnPolicy.exchangeOnlyCategories` et `nonRefundableCategories` ne
// désignent que des catégories que le marchand vend encore, et sont vides
// quand il n'en vend qu'une (une règle « par catégorie » n'a alors plus de sens).

import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { VendorCategory } from '@/lib/constants'
import { vendorCategoriesSchema } from '@/lib/vendor-categories'
import { vendorShopSchema } from '@/lib/services/vendor-account'

/**
 * Liste blanche stricte : toute autre clé (status, userId, email, id…) fait
 * échouer la validation au lieu d'être ignorée en silence.
 */
export const vendorProfileSchema = vendorShopSchema
  .extend({ categories: vendorCategoriesSchema })
  .strict()

export type VendorProfileInput = z.infer<typeof vendorProfileSchema>

/** Erreurs renvoyées au formulaire du profil, une par champ (`form` : générale). */
export type ProfileFieldErrors = Partial<
  Record<'companyName' | 'phone' | 'address' | 'website' | 'categories' | 'form', string>
>

type PolicyCategories = {
  exchangeOnlyCategories:  string[]
  nonRefundableCategories: string[]
}

/** Règles par catégorie restantes une fois `categories` appliquées. */
export function pruneCategoryRules(policy: PolicyCategories, categories: readonly string[]): PolicyCategories {
  if (categories.length <= 1) return { exchangeOnlyCategories: [], nonRefundableCategories: [] }
  const kept = new Set(categories)
  return {
    exchangeOnlyCategories:  policy.exchangeOnlyCategories.filter((c) => kept.has(c)),
    nonRefundableCategories: policy.nonRefundableCategories.filter((c) => kept.has(c)),
  }
}

/**
 * Enregistre les catégories du marchand et nettoie sa politique de retour.
 * À appeler dans une transaction, avec l'identifiant obtenu par la session.
 */
export async function setVendorCategories(
  tx: Prisma.TransactionClient,
  where: { id: string } | { userId: string },
  categories: VendorCategory[],
) {
  const vendor = await tx.vendor.update({
    where,
    data:   { vendorCategories: categories },
    select: { id: true },
  })

  const policy = await tx.returnPolicy.findUnique({
    where:  { vendorId: vendor.id },
    select: { exchangeOnlyCategories: true, nonRefundableCategories: true },
  })
  if (!policy) return

  const pruned = pruneCategoryRules(policy, categories)
  const unchanged =
    pruned.exchangeOnlyCategories.length  === policy.exchangeOnlyCategories.length &&
    pruned.nonRefundableCategories.length === policy.nonRefundableCategories.length
  if (unchanged) return

  await tx.returnPolicy.update({ where: { vendorId: vendor.id }, data: pruned })
}

/** Met à jour la boutique et ses catégories en une seule transaction. */
export async function updateVendorProfile(vendorId: string, data: VendorProfileInput) {
  return prisma.$transaction(async (tx) => {
    await tx.vendor.update({
      where: { id: vendorId },
      data: {
        companyName: data.companyName,
        phone:       data.phone,
        address:     data.address,
        website:     data.website ?? null,
      },
    })
    await setVendorCategories(tx, { id: vendorId }, data.categories)
  })
}
