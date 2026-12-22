// lib/dzbuild/http.ts — Flowmerce
//
// Commun aux routes /api/integrations/dzbuild : marchand connecté et
// redirections. Serveur uniquement.

import { NextResponse } from 'next/server'
import { getSessionFromRequest } from '@/lib/getSession'
import { prisma } from '@/lib/prisma'
import { isVendorBlocked } from '@/lib/vendorGuard'
import { DZBUILD_PAGE, type DzbuildOutcome } from './outcomes'

export type VendorAccess =
  | { ok: true; vendorId: string }
  | { ok: false; reason: 'signed_out' | 'blocked' }

/** Marchand de la session, relu en base : jamais un identifiant venu du navigateur. */
export async function requireVendor(): Promise<VendorAccess> {
  const session = await getSessionFromRequest()
  if (!session?.user?.id) return { ok: false, reason: 'signed_out' }
  const vendor = await prisma.vendor.findUnique({
    where:  { userId: session.user.id },
    select: { id: true, status: true, rejectionReason: true },
  })
  if (!vendor || isVendorBlocked(vendor, session.user.role)) return { ok: false, reason: 'blocked' }
  return { ok: true, vendorId: vendor.id }
}

/** `requireVendor` pour une route JSON : la réponse d'erreur est prête à renvoyer. */
export async function requireVendorJson(): Promise<
  { ok: true; vendorId: string } | { ok: false; response: NextResponse }
> {
  const access = await requireVendor()
  if (access.ok) return access
  return {
    ok: false,
    response: access.reason === 'signed_out'
      ? NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
      : NextResponse.json({ error: 'Accès refusé' }, { status: 403 }),
  }
}

/** Redirection jamais mise en cache. Chemin relatif : même hôte que la requête, proxy compris. */
export function redirectTo(location: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' } })
}

export const redirectOutcome = (outcome: DzbuildOutcome) => redirectTo(`${DZBUILD_PAGE}?dzbuild=${outcome}`)

export const redirectNoAccess = (reason: 'signed_out' | 'blocked') =>
  redirectTo(reason === 'signed_out' ? `/auth/login?callbackUrl=${encodeURIComponent(DZBUILD_PAGE)}` : '/dashboard')
