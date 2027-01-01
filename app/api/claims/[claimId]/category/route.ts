// app/api/claims/[claimId]/category/route.ts — Flowmerce
//
// Correction de la catégorie produit d'une réclamation par le marchand, avant
// décision. La boutique est lue depuis la SESSION : aucun paramètre ne permet
// de corriger la réclamation d'une autre boutique.
// Règles : lib/services/claim-category-correction.ts.
//
// PATCH { category: '<VendorCategory>' } — aucun autre champ accepté.

import { NextRequest, NextResponse } from 'next/server'
import { prisma }                    from '@/lib/prisma'
import { getSessionServer }          from '@/lib/getSession'
import { correctClaimCategory }      from '@/lib/services/claim-category-correction'
import { termsRequiredResponse } from '@/lib/terms-guard'

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ claimId: string }> },
) {
  const session = await getSessionServer()
  if (!session?.user) {
    return NextResponse.json({ error: 'Non authentifié' }, { status: 401 })
  }
  const termsRequired = await termsRequiredResponse(session.user)
  if (termsRequired) return termsRequired
  const user = session.user

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id }, select: { id: true } })
  if (!vendor) {
    return NextResponse.json({ error: 'Réservé au marchand de la réclamation.' }, { status: 403 })
  }

  let body: unknown
  try { body = await req.json() }
  catch { return NextResponse.json({ error: 'Body JSON invalide' }, { status: 400 }) }

  const { claimId } = await params
  const result = await correctClaimCategory({
    claimId,
    vendorId: vendor.id,
    actor:    user.email ?? user.id,
    body,
  })
  return NextResponse.json(result.body, { status: result.status })
}
