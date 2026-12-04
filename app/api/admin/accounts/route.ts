// app/api/admin/accounts/route.ts
//
// Création d'un compte marchand par un administrateur, depuis une entrée de la
// liste d'attente (`waitlistEntryId`) ou directement (« Nouveau compte »).
//
// Mêmes entités que l'ancienne inscription publique (User + Vendor PENDING),
// sans mot de passe : le marchand le définit via le lien d'invitation, valable
// 48 h. Compte, jeton et conversion de l'entrée sont écrits dans une seule
// transaction ; l'email part après, et son échec n'annule pas la création
// (l'administrateur peut renvoyer l'invitation depuis la liste).

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getSessionFromRequest } from '@/lib/getSession'
import { log } from '@/lib/logger'
import {
  EmailAlreadyUsedError,
  createVendorAccount,
  unusablePasswordHash,
  vendorAccountSchema,
} from '@/lib/services/vendor-account'
import { createInvitation, sendInvitationEmail } from '@/lib/services/invitation'

const CreateAccountSchema = vendorAccountSchema.extend({
  waitlistEntryId: z.string().min(1).optional(),
})

class WaitlistEntryError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message)
  }
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest()
  if (!session) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  if (session.user?.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Réservé aux administrateurs' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body JSON invalide' }, { status: 400 })
  }

  const parsed = CreateAccountSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Données invalides', details: parsed.error.issues },
      { status: 400 },
    )
  }
  const { waitlistEntryId, ...data } = parsed.data

  const passwordHash = await unusablePasswordHash()

  let created: { user: { id: string; email: string; name: string }; token: string }
  try {
    created = await prisma.$transaction(async (tx) => {
      const user = await createVendorAccount(data, passwordHash, tx)

      if (waitlistEntryId) {
        const converted = await tx.waitlistEntry.updateMany({
          where: { id: waitlistEntryId, convertedAt: null },
          data:  { convertedAt: new Date(), userId: user.id },
        })
        if (converted.count !== 1) {
          const exists = await tx.waitlistEntry.findUnique({ where: { id: waitlistEntryId } })
          throw exists
            ? new WaitlistEntryError(409, 'Un compte a déjà été créé pour cette demande')
            : new WaitlistEntryError(404, 'Demande introuvable')
        }
      }

      const token = await createInvitation(user.id, tx)
      return { user, token }
    })
  } catch (err) {
    if (err instanceof EmailAlreadyUsedError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    if (err instanceof WaitlistEntryError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    log.error('admin.accounts.create_error', { err: String(err) })
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 })
  }

  log.info('admin.accounts.created', {
    userId: created.user.id,
    by:     session.user.email,
    fromWaitlist: Boolean(waitlistEntryId),
  })

  let invitationSent = true
  try {
    await sendInvitationEmail(created.user, created.token)
  } catch {
    // Déjà logué par sendEmail. Le compte existe : on le signale sans échouer.
    invitationSent = false
  }

  return NextResponse.json({ userId: created.user.id, invitationSent }, { status: 201 })
}
