// app/api/admin/accounts/[userId]/invitation/route.ts
//
// Renvoi de l'invitation d'un compte créé par un administrateur : un nouveau
// jeton (48 h) remplace le précédent. Refusé si le marchand a déjà défini son
// mot de passe.

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getSessionFromRequest } from '@/lib/getSession'
import { log } from '@/lib/logger'
import { getInvitationStatuses, resendInvitation } from '@/lib/services/invitation'

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const session = await getSessionFromRequest()
  if (!session) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  if (session.user?.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Réservé aux administrateurs' }, { status: 403 })
  }

  const { userId } = await params
  const user = await prisma.user.findUnique({
    where:  { id: userId },
    select: { id: true, email: true, name: true, role: true },
  })
  if (!user || user.role !== 'VENDOR') {
    return NextResponse.json({ error: 'Compte introuvable' }, { status: 404 })
  }

  const status = (await getInvitationStatuses([user.id])).get(user.id)
  if (status === 'ACCEPTED') {
    return NextResponse.json({ error: 'Ce compte est déjà activé' }, { status: 409 })
  }

  try {
    await resendInvitation(user)
  } catch (err) {
    log.error('admin.accounts.resend_error', { userId, err: String(err) })
    return NextResponse.json(
      { error: 'Envoi de l’invitation impossible. Réessayez dans quelques minutes.' },
      { status: 502 },
    )
  }

  log.info('admin.accounts.invitation_resent', { userId, by: session.user.email })
  return NextResponse.json({ ok: true })
}
