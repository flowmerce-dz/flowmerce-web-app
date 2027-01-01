// Acceptation des conditions d'utilisation : lecture et enregistrement.

import { cache } from 'react'
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { TERMS_VERSION } from '@/lib/terms'

type Db = PrismaClient | Prisma.TransactionClient

export async function hasAcceptedTerms(vendorId: string): Promise<boolean> {
  const row = await prisma.vendorTermsAcceptance.findUnique({
    where:  { vendorId_version: { vendorId, version: TERMS_VERSION } },
    select: { id: true },
  })
  return row !== null
}

/**
 * Vrai si cet utilisateur a une boutique qui n'a pas accepté la version actuelle.
 * Une seule lecture par rendu (layout, garde et page la demandent chacun).
 */
export const mustAcceptTerms = cache(async (userId: string): Promise<boolean> => {
  const vendor = await prisma.vendor.findUnique({
    where:  { userId },
    select: { termsAcceptances: { where: { version: TERMS_VERSION }, select: { id: true } } },
  })
  return vendor !== null && vendor.termsAcceptances.length === 0
})

/** Enregistre l'accord. Double envoi : la première ligne, et sa date, sont gardées. */
export async function recordTermsAcceptance(vendorId: string, db: Db = prisma): Promise<void> {
  await db.vendorTermsAcceptance.createMany({
    data:           [{ vendorId, version: TERMS_VERSION }],
    skipDuplicates: true,
  })
}
