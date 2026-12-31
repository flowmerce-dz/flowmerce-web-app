// lib/services/password-reset.ts
//
// Mot de passe oublié : un lien reçu par email permet d'en choisir un nouveau.
//
// Même mécanisme que l'invitation (lib/services/invitation.ts), dans la même
// table `VerificationToken`, avec un autre préfixe : un jeton d'invitation ne
// vaut rien ici, et inversement.
//   identifier  `reset:<userId>`
//   token       SHA-256 du jeton envoyé par email, jamais le jeton en clair
//   expires     création + 1 h
//
// La réponse à une demande ne dépend que du format de l'adresse : chercher le
// compte, créer le jeton et envoyer l'email se font APRÈS elle (`defer`). Ni sa
// durée ni son contenu ne disent donc si un compte existe.
//
// Aucun jeton, email ni mot de passe n'est journalisé.

import { createHash, randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { escapeHtml, sendEmail, withNoReplyFooter } from '@/lib/email'
import { EMAIL_BASE_URL, EMAIL_COLORS, renderEmailLayout } from '@/lib/email-layout'
import { BCRYPT_ROUNDS } from '@/lib/services/vendor-account'
import {
  createInvitation,
  hashInvitationToken as hashToken,
  invitationIdentifier,
  sendInvitationEmail,
} from '@/lib/services/invitation'

const HOUR_MS = 60 * 60 * 1000
export const PASSWORD_RESET_TTL_MS = HOUR_MS

/** Demandes par heure : par adresse (hachée) et par IP. */
export const RESET_EMAIL_MAX = 3
export const RESET_IP_MAX    = 10

export const FORGOT_PASSWORD_PATH = '/auth/mot-de-passe-oublie'
const NEW_PASSWORD_PATH = '/auth/nouveau-mot-de-passe'
const IDENTIFIER_PREFIX = 'reset:'

const resetIdentifier = (userId: string) => `${IDENTIFIER_PREFIX}${userId}`

// ── Demande ──────────────────────────────────────────────────────────────────

const emailSchema = z.string().trim().max(254).email()

/** Planifie une tâche après la réponse (`after()` de next/server en production). */
export type Defer = (task: () => Promise<void>) => void

/**
 * `accepted` ne dit jamais si un compte existe, ni si une limite est atteinte.
 * Seule une adresse mal formée est signalée.
 */
export async function requestPasswordReset(
  rawEmail: string,
  ip: string | null,
  defer: Defer,
): Promise<'accepted' | 'invalid_email'> {
  const parsed = emailSchema.safeParse(rawEmail)
  if (!parsed.success) return 'invalid_email'
  const email = parsed.data

  // L'IP d'abord : une IP bloquée n'use pas les demandes permises à une adresse.
  if (ip && !(await checkRateLimit(`password-reset:ip:${ip}`, RESET_IP_MAX, HOUR_MS))) {
    log.warn('password_reset.rate_limited', { scope: 'ip' })
    return 'accepted'
  }
  const emailHash = createHash('sha256').update(email.toLowerCase()).digest('hex')
  if (!(await checkRateLimit(`password-reset:email:${emailHash}`, RESET_EMAIL_MAX, HOUR_MS))) {
    log.warn('password_reset.rate_limited', { scope: 'email' })
    return 'accepted'
  }

  defer(() => issueLink(email))
  return 'accepted'
}

type Account = { id: string; email: string; name: string; password: string | null }

/**
 * Compte de cette adresse. L'inscription garde la casse saisie : on l'ignore,
 * sauf si plusieurs comptes ne diffèrent que par elle (seule l'adresse exacte
 * compte alors). Revérifié ici : la recherche insensible à la casse de
 * PostgreSQL (ILIKE) traite `_` comme un joker.
 */
async function findAccount(email: string): Promise<Account | null> {
  const rows = await prisma.user.findMany({
    where:  { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, email: true, name: true, password: true },
  })
  const same = rows.filter((u) => u.email.toLowerCase() === email.toLowerCase())
  return same.find((u) => u.email === email) ?? (same.length === 1 ? same[0] : null)
}

/** Après la réponse. Ne lève jamais : une erreur est journalisée sans adresse ni message (le SMTP y cite le destinataire). */
async function issueLink(email: string): Promise<void> {
  let step: 'lookup' | 'token' | 'send' = 'lookup'
  let userId: string | undefined
  try {
    const user = await findAccount(email)
    if (!user) return
    userId = user.id

    step = 'token'
    const link = await prisma.$transaction((tx) => createLink(user.id, tx))

    step = 'send'
    if (link.kind === 'invitation') await sendInvitationEmail(user, link.token, { privateLog: true })
    else await sendPasswordResetEmail(user, link.token)
    log.info('password_reset.sent', { userId, kind: link.kind })
  } catch (err) {
    log.error('password_reset.send_error', { step, userId, err: err instanceof Error ? err.name : 'unknown' })
  }
}

/**
 * Compte pas encore activé (invitation en attente ou expirée) : une nouvelle
 * invitation, car elle seule permet de choisir ses catégories. Sinon un lien de
 * changement. Dans les deux cas, l'ancien lien du même type ne vaut plus rien.
 *
 * Verrou par compte : sans lui, deux demandes simultanées laisseraient deux
 * liens valables, chacune ne voyant pas le jeton de l'autre.
 */
async function createLink(
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<{ kind: 'invitation' | 'reset'; token: string }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`password-link:${userId}`}, 0))`

  const pending = await tx.verificationToken.deleteMany({ where: { identifier: invitationIdentifier(userId) } })
  if (pending.count > 0) return { kind: 'invitation', token: await createInvitation(userId, tx) }

  const token      = randomBytes(32).toString('base64url')
  const identifier = resetIdentifier(userId)
  await tx.verificationToken.deleteMany({ where: { identifier } })
  await tx.verificationToken.create({
    data: { identifier, token: hashToken(token), expires: new Date(Date.now() + PASSWORD_RESET_TTL_MS) },
  })
  return { kind: 'reset', token }
}

// ── Lien ─────────────────────────────────────────────────────────────────────

export type PasswordResetCheck =
  | { ok: true; userId: string }
  | { ok: false; reason: 'INVALID' | 'EXPIRED' }

/** Vérifie un jeton reçu dans l'URL, sans le consommer. */
export async function checkPasswordReset(token: string, now = new Date()): Promise<PasswordResetCheck> {
  if (!token) return { ok: false, reason: 'INVALID' }

  const row = await prisma.verificationToken.findUnique({ where: { token: hashToken(token) } })
  if (!row || !row.identifier.startsWith(IDENTIFIER_PREFIX)) return { ok: false, reason: 'INVALID' }
  if (row.expires <= now) return { ok: false, reason: 'EXPIRED' }

  return { ok: true, userId: row.identifier.slice(IDENTIFIER_PREFIX.length) }
}

export type ResetPasswordResult =
  | { ok: true; user: { id: string; email: string; name: string }; changedAt: Date }
  | { ok: false; reason: 'INVALID' | 'EXPIRED' }

/**
 * Change le mot de passe et consomme le jeton, dans une seule transaction. La
 * suppression conditionnelle sert de verrou : deux envois simultanés du même
 * lien ne peuvent pas aboutir tous les deux.
 *
 * `passwordChangedAt` ferme les sessions ouvertes avant (lib/auth-callbacks.ts).
 */
export async function resetPassword(
  token: string,
  password: string,
  now = new Date(),
): Promise<ResetPasswordResult> {
  const check = await checkPasswordReset(token, now)
  if (!check.ok) return check

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)
  const identifier   = resetIdentifier(check.userId)

  return prisma.$transaction(async (tx) => {
    const consumed = await tx.verificationToken.deleteMany({
      where: { identifier, token: hashToken(token), expires: { gt: now } },
    })
    if (consumed.count !== 1) return { ok: false, reason: 'INVALID' } as const

    const user = await tx.user.update({
      where:  { id: check.userId },
      data: {
        password:          passwordHash,
        passwordChangedAt: now,
        // Code e-mail d'un compte sans mot de passe (lib/partners/password-setup) : sans objet désormais.
        passwordSetupCodeHash:      null,
        passwordSetupCodeExpiresAt: null,
        passwordSetupCodeAttempts:  0,
      },
      select: { id: true, email: true, name: true },
    })
    return { ok: true, user, changedAt: now } as const
  })
}

// ── Emails ───────────────────────────────────────────────────────────────────

const greetingHtml = (name: string) =>
  `<p style="margin:0 0 14px;">Bonjour <strong style="color:${EMAIL_COLORS.ink};">${escapeHtml(name)}</strong>,</p>`

async function sendPasswordResetEmail(user: Account, token: string): Promise<void> {
  // Adresse fixe du site, jamais l'en-tête Host de la requête.
  const url = `${EMAIL_BASE_URL}${NEW_PASSWORD_PATH}/${encodeURIComponent(token)}`
  // Compte créé par Shopify, YouCan ou WooCommerce : souvent sans mot de passe.
  const intro = user.password
    ? 'Vous avez demandé à changer le mot de passe de votre compte Flowmerce. Choisissez-en un nouveau avec ce lien.'
    : 'Votre compte Flowmerce n’a pas encore de mot de passe. Choisissez-en un avec ce lien pour vous connecter aussi par email.'

  await sendEmail({
    to:         user.email,
    audience:   'vendor',
    privateLog: true,
    subject:    'Choisissez votre nouveau mot de passe Flowmerce',
    text: withNoReplyFooter([
      `Bonjour ${user.name},`,
      '',
      intro,
      url,
      '',
      `Identifiant de connexion : ${user.email}`,
      'Ce lien est valable 1 heure et ne sert qu’une seule fois.',
      'Vous n’avez rien demandé ? Ignorez cet email : votre compte ne change pas.',
    ].join('\n')),
    html: renderEmailLayout({
      title:     'Choisissez votre nouveau mot de passe',
      preheader: 'Ce lien est valable 1 heure.',
      heading:   'Choisissez votre nouveau mot de passe',
      intro:     `${greetingHtml(user.name)}<p style="margin:0;">${intro}</p>`,
      details:   [{ label: 'Identifiant', value: user.email }],
      cta:       { label: 'Choisir mon mot de passe', url },
      notice:    'Ce lien est valable <strong>1&nbsp;heure</strong> et ne sert qu’une seule fois.',
      footnote:  'Vous n’avez rien demandé&nbsp;? Ignorez cet email&nbsp;: votre compte ne change pas.',
    }),
  })
}

/** Prévient l'utilisateur. Ne lève jamais : le changement est déjà fait. */
export async function sendPasswordChangedEmail(
  user: { id: string; email: string; name: string },
  changedAt: Date,
): Promise<void> {
  const when = changedAt.toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Algiers' })
  const url  = `${EMAIL_BASE_URL}${FORGOT_PASSWORD_PATH}`
  try {
    await sendEmail({
      to:         user.email,
      audience:   'vendor',
      privateLog: true,
      subject:    'Votre mot de passe Flowmerce a été modifié',
      text: withNoReplyFooter([
        `Bonjour ${user.name},`,
        '',
        `Un nouveau mot de passe a été choisi pour votre compte Flowmerce le ${when}.`,
        'Les sessions ouvertes avant ce changement ont été fermées.',
        '',
        `Ce n’était pas vous ? Changez-le tout de suite : ${url}`,
        'Puis écrivez-nous.',
      ].join('\n')),
      html: renderEmailLayout({
        title:     'Votre mot de passe a été modifié',
        preheader: 'Un nouveau mot de passe a été choisi pour votre compte.',
        heading:   'Votre mot de passe a été modifié',
        intro: `${greetingHtml(user.name)}
          <p style="margin:0;">Un nouveau mot de passe a été choisi pour votre compte Flowmerce.
          Les sessions ouvertes avant ce changement ont été fermées.</p>`,
        details: [{ label: 'Compte', value: user.email }, { label: 'Date', value: when }],
        notice:  `Ce n’était pas vous&nbsp;? <a href="${escapeHtml(url)}" style="color:${EMAIL_COLORS.accent};">Changez-le tout de suite</a>, puis écrivez-nous.`,
      }),
    })
  } catch (err) {
    log.error('password_reset.notice_error', { userId: user.id, err: err instanceof Error ? err.name : 'unknown' })
  }
}
