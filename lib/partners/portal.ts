// lib/partners/portal.ts — Flowmerce
//
// Espace partenaire (/espace-partenaire) : le partenaire y crée son mot de
// passe puis génère lui-même son client_secret. Ni l'admin ni un e-mail ne
// voient jamais passer le secret ; Flowmerce n'en garde que l'empreinte.
//
// Comptes distincts des utilisateurs NextAuth (vendeur, admin) : une session
// partenaire n'ouvre aucune autre page de Flowmerce.
//
// Sécurité :
//   · invitation : jeton 32 octets haché, usage unique, 72 h ; une nouvelle
//     invitation annule les précédentes ; le lien porte le jeton après « # »
//     (jamais envoyé au serveur, ni journalisé, ni transmis en Referer) ;
//   · activation (ou nouveau mot de passe) : ferme toutes les sessions ;
//   · session : jeton haché, 12 h, cookie httpOnly / SameSite=Strict limité à
//     /espace-partenaire ;
//   · connexion : quotas par IP et par e-mail, même réponse que le compte
//     existe ou non, temps de calcul comparable (bcrypt factice) ;
//   · secret : confirmé par un code e-mail (6 chiffres, 10 min, 5 essais),
//     refusé pour une plateforme suspendue, alerte e-mail après génération.

import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { PartnerApp } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { env } from '@/lib/env'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { NO_REPLY_FOOTER_BY_LANG, sendEmail } from '@/lib/email'
import { TEAM_INBOX } from './mail'
import { recordAudit } from './audit'
import { generateEmailCode, generateToken, hashToken, safeEqual } from './crypto'

export const INVITE_TTL_MS       = 72 * 3_600_000
export const SESSION_TTL_MS      = 12 * 3_600_000
export const SECRET_CODE_TTL_MS  = 10 * 60_000
const SECRET_CODE_MAX_ATTEMPTS   = 5
const SECRET_CODE_SEND_MAX       = 3
const SECRET_CODE_SEND_WINDOW_MS = 15 * 60_000
const LOGIN_IP_MAX               = 10
const LOGIN_EMAIL_MAX            = 5
const LOGIN_WINDOW_MS            = 15 * 60_000
export const PASSWORD_MIN        = 12
const PASSWORD_MAX               = 200

export const PORTAL_COOKIE       = 'fm_partner_session'
export const PORTAL_COOKIE_PATH  = '/espace-partenaire'
export const INVITE_TOKEN_RE     = /^fpi_[A-Za-z0-9_-]{43}$/
const SESSION_TOKEN_RE           = /^fpp_[A-Za-z0-9_-]{43}$/

// Hachage factice : une connexion sur une adresse inconnue coûte le même
// temps qu'une vraie vérification.
// (empreinte d'une valeur aléatoire jetée : ne correspond à aucun mot de passe)
const DUMMY_HASH = '$2b$12$mDYdN0p8SMy0UlJXOB1nAOVhql.wpR3Ru.hd5Tya6BHmfiz8xZaH6'

function baseUrl(): string {
  return env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** E-mail en trois langues (arabe, anglais, français). */
async function sendTrilingualMail(opts: {
  to: string
  subject: string
  blocks: { ar: string[]; en: string[]; fr: string[] }
  link?: string
  emphasis?: string
}): Promise<void> {
  const paragraphs = [
    { dir: 'rtl', lang: 'ar', lines: opts.blocks.ar, footer: NO_REPLY_FOOTER_BY_LANG.ar },
    { dir: 'ltr', lang: 'en', lines: opts.blocks.en, footer: NO_REPLY_FOOTER_BY_LANG.en },
    { dir: 'ltr', lang: 'fr', lines: opts.blocks.fr, footer: NO_REPLY_FOOTER_BY_LANG.fr },
  ]
  const extra = [opts.emphasis, opts.link].filter(Boolean) as string[]
  const text = paragraphs.map((p) => [...p.lines, ...extra, '', ...p.footer].join('\n')).join('\n\n')
  const html = `<!DOCTYPE html>
<html lang="fr"><body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;">
<tr><td style="padding:28px;">
${paragraphs.map((p) => `<div dir="${p.dir}" lang="${p.lang}" style="margin:0 0 22px;font-size:14px;line-height:1.6;">
${p.lines.map((l) => `<p style="margin:0 0 6px;">${escapeHtml(l)}</p>`).join('')}
${opts.emphasis ? `<p style="margin:8px 0;font-size:24px;font-weight:bold;letter-spacing:4px;">${escapeHtml(opts.emphasis)}</p>` : ''}
${opts.link ? `<p style="margin:0;"><a href="${escapeHtml(opts.link)}" style="color:#2563eb;">${escapeHtml(opts.link)}</a></p>` : ''}
<p style="margin:12px 0 0;font-size:12px;line-height:1.6;color:#71717a;">${p.footer.map((l) => escapeHtml(l)).join('<br>')}</p>
</div>`).join('\n')}
<p style="margin:0;font-size:12px;color:#71717a;">— Flowmerce</p>
</td></tr></table></body></html>`
  await sendEmail({
    replyTo: `"Flowmerce" <${TEAM_INBOX}>`,
    to: opts.to,
    // Contact professionnel de la plateforme : jamais un client final.
    audience: 'vendor',
    subject: opts.subject,
    text,
    html,
  })
}

// ── Invitation (admin) ───────────────────────────────────────────────────────

export type InviteResult = { ok: true; email: string } | { ok: false; code: 'not_found' | 'email_taken' | 'send_failed' }

/**
 * Crée (ou retrouve) l'espace de la plateforme et envoie un lien d'activation
 * à son adresse de contact. Sert aussi à redonner l'accès (mot de passe perdu).
 */
export async function invitePartner(partnerAppId: string, adminId: string): Promise<InviteResult> {
  const partner = await prisma.partnerApp.findUnique({
    where:  { id: partnerAppId },
    select: { id: true, name: true, contactEmail: true, account: { select: { id: true, email: true } } },
  })
  if (!partner) return { ok: false, code: 'not_found' }
  const email = partner.contactEmail.trim().toLowerCase()

  let accountId = partner.account?.id
  if (!accountId) {
    const taken = await prisma.partnerAccount.findUnique({ where: { email }, select: { id: true } })
    if (taken) return { ok: false, code: 'email_taken' }
    accountId = (await prisma.partnerAccount.create({ data: { partnerAppId, email } })).id
  } else if (partner.account!.email !== email) {
    // Adresse de contact modifiée par l'admin : l'espace la suit.
    const taken = await prisma.partnerAccount.findUnique({ where: { email }, select: { id: true } })
    if (taken && taken.id !== accountId) return { ok: false, code: 'email_taken' }
    await prisma.partnerAccount.update({ where: { id: accountId }, data: { email } })
  }

  const token = generateToken('fpi')
  await prisma.$transaction([
    prisma.partnerAccountInvite.updateMany({ where: { accountId, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.partnerAccountInvite.create({
      data: { accountId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + INVITE_TTL_MS) },
    }),
  ])

  // Le jeton après « # » : jamais envoyé au serveur ni inscrit dans un journal.
  const link = `${baseUrl()}/espace-partenaire/activation#${token}`
  try {
    await sendTrilingualMail({
      to: email,
      subject: 'Flowmerce · مساحة الشريك · Partner space · Espace partenaire',
      blocks: {
        ar: [
          `مرحباً، تمت الموافقة على طلب الشراكة الخاص بـ ${partner.name}.`,
          'لتفعيل مساحة الشريك، اختاروا كلمة مرور عبر الرابط التالي، ثم أنشئوا مفتاح client_secret الخاص بكم.',
          'الرابط صالح لمدة 72 ساعة ويُستخدم مرة واحدة.',
        ],
        en: [
          `Hello, the partnership application for ${partner.name} has been accepted.`,
          'To activate your partner space, choose a password using the link below, then generate your client_secret.',
          'The link is valid for 72 hours and can be used once.',
        ],
        fr: [
          `Bonjour, la candidature partenaire de ${partner.name} est acceptée.`,
          'Pour activer votre espace partenaire, choisissez un mot de passe avec le lien ci-dessous, puis générez votre client_secret.',
          'Le lien est valable 72 heures et ne sert qu’une fois.',
        ],
      },
      link,
    })
  } catch (err) {
    log.error('partner_portal.invite_send_error', { err: err instanceof Error ? err.name : 'unknown' })
    return { ok: false, code: 'send_failed' }
  }

  await recordAudit({ action: 'PORTAL_INVITED', actorType: 'ADMIN', actorId: adminId, partnerAppId })
  return { ok: true, email }
}

// ── Activation ───────────────────────────────────────────────────────────────

export type ActivateResult =
  | { ok: true; sessionToken: string }
  | { ok: false; code: 'invalid_link' | 'weak_password' | 'rate_limited' }

export function isAcceptablePassword(pw: string): boolean {
  return pw.length >= PASSWORD_MIN && pw.length <= PASSWORD_MAX && /\S/.test(pw)
}

export async function activateAccount(rawToken: string, password: string, ip: string | null): Promise<ActivateResult> {
  if (!(await checkRateLimit(`partner-portal:activate:${ip ?? 'unknown'}`, 10, LOGIN_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }
  if (!INVITE_TOKEN_RE.test(rawToken)) return { ok: false, code: 'invalid_link' }
  if (!isAcceptablePassword(password)) return { ok: false, code: 'weak_password' }

  const invite = await prisma.partnerAccountInvite.findUnique({ where: { tokenHash: hashToken(rawToken) } })
  if (!invite || invite.usedAt || invite.expiresAt.getTime() <= Date.now()) return { ok: false, code: 'invalid_link' }

  // Usage unique, même si deux envois arrivent en même temps.
  const consumed = await prisma.partnerAccountInvite.updateMany({
    where: { id: invite.id, usedAt: null },
    data:  { usedAt: new Date() },
  })
  if (consumed.count !== 1) return { ok: false, code: 'invalid_link' }

  const passwordHash = await bcrypt.hash(password, 12)
  const account = await prisma.partnerAccount.update({
    where: { id: invite.accountId },
    data:  { passwordHash, activatedAt: new Date() },
    select: { id: true, partnerAppId: true },
  })
  // Nouveau mot de passe : toute session ouverte avec l'ancien est fermée.
  await prisma.partnerPortalSession.deleteMany({ where: { accountId: account.id } })

  await recordAudit({ action: 'PORTAL_ACTIVATED', actorType: 'PARTNER', actorId: account.id, partnerAppId: account.partnerAppId })
  return { ok: true, sessionToken: await createSession(account.id) }
}

// ── Sessions ─────────────────────────────────────────────────────────────────

async function createSession(accountId: string): Promise<string> {
  const token = generateToken('fpp')
  await prisma.partnerPortalSession.create({
    data: { accountId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
  })
  return token
}

export type PortalSession = {
  accountId: string
  email: string
  partner: Pick<PartnerApp, 'id' | 'name' | 'clientId' | 'status' | 'redirectUris' | 'secretSetAt' | 'website'>
}

export async function readPortalSession(rawToken: string | undefined | null): Promise<PortalSession | null> {
  if (!rawToken || !SESSION_TOKEN_RE.test(rawToken)) return null
  const session = await prisma.partnerPortalSession.findUnique({
    where:  { tokenHash: hashToken(rawToken) },
    select: {
      expiresAt: true,
      account: {
        select: {
          id: true, email: true, activatedAt: true,
          partnerApp: {
            select: { id: true, name: true, clientId: true, status: true, redirectUris: true, secretSetAt: true, website: true },
          },
        },
      },
    },
  })
  if (!session || session.expiresAt.getTime() <= Date.now() || !session.account.activatedAt) return null
  return { accountId: session.account.id, email: session.account.email, partner: session.account.partnerApp }
}

export async function endPortalSession(rawToken: string | undefined | null): Promise<void> {
  if (!rawToken || !SESSION_TOKEN_RE.test(rawToken)) return
  await prisma.partnerPortalSession.deleteMany({ where: { tokenHash: hashToken(rawToken) } })
}

// ── Connexion ────────────────────────────────────────────────────────────────

export type LoginResult = { ok: true; sessionToken: string } | { ok: false; code: 'invalid' | 'rate_limited' }

export async function loginPartner(emailRaw: string, password: string, ip: string | null): Promise<LoginResult> {
  const email = emailRaw.trim().toLowerCase().slice(0, 200)
  const allowed =
    (await checkRateLimit(`partner-portal:login:ip:${ip ?? 'unknown'}`, LOGIN_IP_MAX, LOGIN_WINDOW_MS)) &&
    (await checkRateLimit(`partner-portal:login:email:${email}`, LOGIN_EMAIL_MAX, LOGIN_WINDOW_MS))
  if (!allowed) return { ok: false, code: 'rate_limited' }

  const account = email
    ? await prisma.partnerAccount.findUnique({ where: { email }, select: { id: true, partnerAppId: true, passwordHash: true } })
    : null
  const valid = await bcrypt.compare(password.slice(0, PASSWORD_MAX), account?.passwordHash ?? DUMMY_HASH)
  if (!account?.passwordHash || !valid) return { ok: false, code: 'invalid' }

  await recordAudit({ action: 'PORTAL_LOGIN', actorType: 'PARTNER', actorId: account.id, partnerAppId: account.partnerAppId, ip })
  return { ok: true, sessionToken: await createSession(account.id) }
}

// ── Génération du secret ─────────────────────────────────────────────────────

function secretCodeHash(codeId: string, code: string): string {
  return hashToken(`partner-secret:${codeId}:${code}`)
}

export type SendSecretCodeResult = { ok: true } | { ok: false; code: 'suspended' | 'rate_limited' | 'send_failed' }

export async function sendSecretCode(session: PortalSession): Promise<SendSecretCodeResult> {
  if (session.partner.status === 'SUSPENDED') return { ok: false, code: 'suspended' }
  if (!(await checkRateLimit(`partner-portal:secret-code:${session.accountId}`, SECRET_CODE_SEND_MAX, SECRET_CODE_SEND_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }

  const code = generateEmailCode()
  // Un seul code valable à la fois.
  await prisma.partnerSecretCode.updateMany({ where: { accountId: session.accountId, usedAt: null }, data: { usedAt: new Date() } })
  const id = randomUUID()
  await prisma.partnerSecretCode.create({
    data: { id, accountId: session.accountId, codeHash: secretCodeHash(id, code), expiresAt: new Date(Date.now() + SECRET_CODE_TTL_MS) },
  })

  try {
    await sendTrilingualMail({
      to: session.email,
      subject: `Flowmerce · ${code}`,
      blocks: {
        ar: ['رمز تأكيد إنشاء مفتاح client_secret. صالح لمدة 10 دقائق.', 'إذا لم تطلبوا ذلك، غيّروا كلمة المرور واتصلوا بـ Flowmerce.'],
        en: ['Confirmation code to generate your client_secret. Valid for 10 minutes.', 'If you did not request it, change your password and contact Flowmerce.'],
        fr: ['Code de confirmation pour générer votre client_secret. Valable 10 minutes.', 'Si vous n’êtes pas à l’origine de cette demande, contactez Flowmerce.'],
      },
      emphasis: code,
    })
  } catch (err) {
    log.error('partner_portal.secret_code_send_error', { err: err instanceof Error ? err.name : 'unknown' })
    return { ok: false, code: 'send_failed' }
  }
  await recordAudit({ action: 'PORTAL_SECRET_CODE_SENT', actorType: 'PARTNER', actorId: session.accountId, partnerAppId: session.partner.id })
  return { ok: true }
}

export type GenerateSecretResult =
  | { ok: true; clientId: string; clientSecret: string }
  | { ok: false; code: 'suspended' | 'invalid_code' | 'expired' | 'too_many_attempts' }

export async function generateSecretWithCode(session: PortalSession, rawCode: string): Promise<GenerateSecretResult> {
  if (session.partner.status === 'SUSPENDED') return { ok: false, code: 'suspended' }
  const code = rawCode.replace(/\s/g, '')

  const row = await prisma.partnerSecretCode.findFirst({
    where:   { accountId: session.accountId, usedAt: null },
    orderBy: { createdAt: 'desc' },
  })
  if (!row || row.expiresAt.getTime() <= Date.now()) return { ok: false, code: 'expired' }
  if (row.attempts >= SECRET_CODE_MAX_ATTEMPTS) return { ok: false, code: 'too_many_attempts' }

  if (!/^\d{6}$/.test(code) || !safeEqual(secretCodeHash(row.id, code), row.codeHash)) {
    await prisma.partnerSecretCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } })
    return { ok: false, code: row.attempts + 1 >= SECRET_CODE_MAX_ATTEMPTS ? 'too_many_attempts' : 'invalid_code' }
  }

  const consumed = await prisma.partnerSecretCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } })
  if (consumed.count !== 1) return { ok: false, code: 'expired' }

  const clientSecret = generateToken('fms')
  await prisma.partnerApp.update({
    where: { id: session.partner.id },
    data:  { secretHash: hashToken(clientSecret), secretSetAt: new Date() },
  })
  await recordAudit({ action: 'PORTAL_SECRET_GENERATED', actorType: 'PARTNER', actorId: session.accountId, partnerAppId: session.partner.id })

  try {
    await sendTrilingualMail({
      to: session.email,
      subject: 'Flowmerce · client_secret',
      blocks: {
        ar: [`تم إنشاء مفتاح client_secret جديد لـ ${session.partner.name}. المفتاح السابق لم يعد صالحاً.`, 'إذا لم تقوموا بذلك، اتصلوا بـ Flowmerce فوراً.'],
        en: [`A new client_secret was generated for ${session.partner.name}. The previous one no longer works.`, 'If this wasn’t you, contact Flowmerce immediately.'],
        fr: [`Un nouveau client_secret a été généré pour ${session.partner.name}. L’ancien ne fonctionne plus.`, 'Si ce n’est pas vous, contactez Flowmerce immédiatement.'],
      },
      link: `${baseUrl()}/espace-partenaire`,
    })
  } catch (err) {
    log.error('partner_portal.secret_alert_error', { err: err instanceof Error ? err.name : 'unknown' })
  }

  return { ok: true, clientId: session.partner.clientId, clientSecret }
}
