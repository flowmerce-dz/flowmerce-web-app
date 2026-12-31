// lib/services/invitation.ts
//
// Invitation d'un marchand dont le compte a été créé par un administrateur.
//
// Le jeton est stocké dans `VerificationToken` (inutilisé par ailleurs : les
// sessions sont en JWT, sans adapter) :
//   identifier  `invite:<userId>`
//   token       SHA-256 du jeton envoyé par email, jamais le jeton en clair
//   expires     création + 48 h
//
// Un seul jeton actif par compte : en créer un nouveau (renvoi) invalide le
// précédent. Le jeton est supprimé quand le mot de passe est défini ; un jeton
// expiré est conservé, ce qui permet à l'administrateur de voir que
// l'invitation a expiré et de la renvoyer.

import { createHash, randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { escapeHtml, sendEmail, withNoReplyFooter } from '@/lib/email'
import { EMAIL_BASE_URL, EMAIL_COLORS, renderEmailLayout } from '@/lib/email-layout'
import { BCRYPT_ROUNDS } from '@/lib/services/vendor-account'
import { setVendorCategories } from '@/lib/services/vendor-profile'
import type { VendorCategory } from '@/lib/constants'

export const INVITATION_TTL_MS = 48 * 60 * 60 * 1000
const IDENTIFIER_PREFIX = 'invite:'

export type InvitationStatus = 'PENDING' | 'EXPIRED' | 'ACCEPTED'

export function invitationIdentifier(userId: string): string {
  return `${IDENTIFIER_PREFIX}${userId}`
}

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Crée un jeton pour ce compte (en remplaçant l'éventuel précédent) et renvoie
 * le jeton en clair. À appeler dans une transaction : la suppression et la
 * création doivent aboutir ensemble, sinon le compte paraîtrait activé.
 */
export async function createInvitation(
  userId: string,
  tx: Prisma.TransactionClient,
  now = new Date(),
): Promise<string> {
  const token      = randomBytes(32).toString('base64url')
  const identifier = invitationIdentifier(userId)

  await tx.verificationToken.deleteMany({ where: { identifier } })
  await tx.verificationToken.create({
    data: {
      identifier,
      token:   hashInvitationToken(token),
      expires: new Date(now.getTime() + INVITATION_TTL_MS),
    },
  })

  return token
}

export function invitationUrl(token: string): string {
  return `${EMAIL_BASE_URL}/invite/${encodeURIComponent(token)}`
}

export async function sendInvitationEmail(
  to: { email: string; name: string },
  token: string,
  { privateLog = false }: { privateLog?: boolean } = {},
) {
  const url = invitationUrl(token)
  await sendEmail({
    to:      to.email,
    audience: 'vendor',
    privateLog,
    subject: 'Votre compte Flowmerce est prêt',
    text: withNoReplyFooter([
      `Bonjour ${to.name},`,
      '',
      'Votre compte Flowmerce est prêt. Définissez votre mot de passe pour y accéder :',
      url,
      '',
      `Identifiant de connexion : ${to.email}`,
      'Ce lien est valable 48 heures et ne sert qu’une seule fois.',
    ].join('\n')),
    html: renderEmailLayout({
      title:     'Votre compte Flowmerce est prêt',
      preheader: 'Définissez votre mot de passe pour accéder à votre espace marchand.',
      heading:   'Votre compte Flowmerce est prêt',
      intro: `
        <p style="margin:0 0 14px;">Bonjour <strong style="color:${EMAIL_COLORS.ink};">${escapeHtml(to.name)}</strong>,</p>
        <p style="margin:0;">Notre équipe a créé votre espace marchand. Il ne vous reste qu’à choisir
        votre mot de passe pour gérer vos retours, votre politique et vos décisions au même endroit.</p>`,
      details: [{ label: 'Identifiant', value: to.email }],
      cta:     { label: 'Définir mon mot de passe', url },
      notice:  'Ce lien est valable <strong>48&nbsp;heures</strong> et ne sert qu’une seule fois. Passé ce délai, demandez-nous simplement une nouvelle invitation.',
      footnote: 'Vous n’attendiez pas cet email&nbsp;? Ignorez-le&nbsp;: sans mot de passe défini, personne ne peut accéder au compte.',
    }),
  })
}

/** Crée une nouvelle invitation (l'ancienne devient invalide) puis l'envoie. */
export async function resendInvitation(user: { id: string; email: string; name: string }) {
  const token = await prisma.$transaction((tx) => createInvitation(user.id, tx))
  await sendInvitationEmail(user, token)
}

export type InvitationCheck =
  | { ok: true; userId: string }
  | { ok: false; reason: 'INVALID' | 'EXPIRED' }

/** Vérifie un jeton reçu dans l'URL, sans le consommer. */
export async function checkInvitation(token: string, now = new Date()): Promise<InvitationCheck> {
  if (!token) return { ok: false, reason: 'INVALID' }

  const row = await prisma.verificationToken.findUnique({
    where: { token: hashInvitationToken(token) },
  })
  if (!row || !row.identifier.startsWith(IDENTIFIER_PREFIX)) return { ok: false, reason: 'INVALID' }
  if (row.expires <= now) return { ok: false, reason: 'EXPIRED' }

  return { ok: true, userId: row.identifier.slice(IDENTIFIER_PREFIX.length) }
}

/**
 * Définit le mot de passe, enregistre les catégories choisies et consomme le
 * jeton, dans une seule transaction : si l'une des écritures échoue, le jeton
 * reste valable. La suppression conditionnelle (jeton + non expiré) fait office
 * de verrou : deux soumissions simultanées du même lien ne peuvent pas aboutir
 * toutes les deux. `categories` est déjà validé par `vendorCategoriesSchema`.
 */
export async function acceptInvitation(
  token: string,
  password: string,
  categories: VendorCategory[],
  now = new Date(),
): Promise<InvitationCheck> {
  const check = await checkInvitation(token, now)
  if (!check.ok) return check

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)
  const hashed       = hashInvitationToken(token)

  return prisma.$transaction(async (tx) => {
    const consumed = await tx.verificationToken.deleteMany({
      where: { token: hashed, expires: { gt: now } },
    })
    if (consumed.count !== 1) return { ok: false, reason: 'INVALID' } as const

    await tx.user.update({ where: { id: check.userId }, data: { password: passwordHash } })
    await setVendorCategories(tx, { userId: check.userId }, categories)
    return check
  })
}

/**
 * État de l'invitation de chaque compte : jeton présent et valide → en attente,
 * jeton expiré → expirée, aucun jeton → acceptée (le jeton n'est supprimé qu'à
 * l'acceptation).
 */
export async function getInvitationStatuses(
  userIds: string[],
  now = new Date(),
): Promise<Map<string, InvitationStatus>> {
  const statuses = new Map<string, InvitationStatus>()
  if (userIds.length === 0) return statuses

  const rows = await prisma.verificationToken.findMany({
    where:  { identifier: { in: userIds.map(invitationIdentifier) } },
    select: { identifier: true, expires: true },
  })
  const byUser = new Map(rows.map((r) => [r.identifier.slice(IDENTIFIER_PREFIX.length), r.expires]))

  for (const id of userIds) {
    const expires = byUser.get(id)
    statuses.set(id, !expires ? 'ACCEPTED' : expires > now ? 'PENDING' : 'EXPIRED')
  }
  return statuses
}
