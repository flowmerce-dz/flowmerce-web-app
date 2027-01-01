// app/api/vendors/profile/route.ts
//
// PUT : le marchand connecté modifie sa boutique et ses catégories.
//
// Le marchand est trouvé par la session, jamais par un identifiant reçu. Le
// corps est validé par une liste blanche stricte (`vendorProfileSchema`) :
// status, userId, email, id ou toute autre clé sont refusés (400).

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getSessionFromRequest } from '@/lib/getSession'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { isVendorBlocked } from '@/lib/vendorGuard'
import { termsRequiredResponse } from '@/lib/terms-guard'
import {
  updateVendorProfile,
  vendorProfileSchema,
  type ProfileFieldErrors,
} from '@/lib/services/vendor-profile'

function fieldErrors(error: z.ZodError): ProfileFieldErrors {
  const out: ProfileFieldErrors = {}
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      out.form ??= `Champ non modifiable : ${issue.keys.join(', ')}.`
      continue
    }
    const key = (issue.path[0] ?? 'form') as keyof ProfileFieldErrors
    out[key] ??= issue.message
  }
  return out
}

export async function PUT(req: Request) {
  const session = await getSessionFromRequest()
  if (!session?.user?.id) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  const termsRequired = await termsRequiredResponse(session.user)
  if (termsRequired) return termsRequired

  const vendor = await prisma.vendor.findUnique({
    where:  { userId: session.user.id },
    select: { id: true, status: true, rejectionReason: true },
  })
  if (!vendor) return NextResponse.json({ error: 'Vendeur introuvable' }, { status: 404 })
  if (isVendorBlocked(vendor, session.user.role)) {
    return NextResponse.json({ error: 'Compte non autorisé' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body JSON invalide' }, { status: 400 })
  }

  const parsed = vendorProfileSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Données invalides', fieldErrors: fieldErrors(parsed.error) },
      { status: 400 },
    )
  }

  try {
    await updateVendorProfile(vendor.id, parsed.data)
  } catch (err) {
    log.error('vendors.profile.update_error', { vendorId: vendor.id, err: String(err) })
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 })
  }

  log.info('vendors.profile.updated', { vendorId: vendor.id })
  return NextResponse.json({
    profile: {
      companyName: parsed.data.companyName,
      phone:       parsed.data.phone,
      address:     parsed.data.address,
      website:     parsed.data.website ?? null,
      categories:  parsed.data.categories,
    },
  })
}
