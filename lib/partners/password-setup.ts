// Code e-mail exigé pour définir un mot de passe depuis une session ouverte
// par une plateforme partenaire : la plateforme reçoit l'URL du ticket et
// peut détenir elle-même la session. Le code, envoyé à l'adresse du compte,
// prouve que c'est bien le vendeur. Code à 6 chiffres, haché et lié au
// compte, 10 min, 5 essais, 3 envois / 15 min.
// Le code brut ne figure que dans le corps de l'e-mail : jamais en journal,
// en audit ni en valeur de retour.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { generateEmailCode, hashToken, safeEqual } from './crypto'
import { recordAudit } from './audit'
import { NO_REPLY_FOOTER_HTML, withNoReplyFooter } from '@/lib/email'
import { sendPartnerEmail } from './mail'

export const PASSWORD_SETUP_CODE_TTL_MS = 600_000
const MAX_ATTEMPTS = 5
const SEND_MAX = 3
const SEND_WINDOW_MS = 900_000

const SUBJECT = 'Votre code pour définir un mot de passe Flowmerce'

export type SendPasswordSetupCodeResult =
  | { ok: true }
  | { ok: false; code: 'not_applicable' | 'rate_limited' | 'send_failed' }

export type VerifyPasswordSetupCodeResult =
  | { ok: true }
  | { ok: false; code: 'invalid_code' | 'expired_code' | 'too_many_attempts' }

/** Condensat lié au compte : un code ne vaut que pour son compte. */
function setupCodeHash(userId: string, code: string): string {
  return hashToken(`${userId}:${code}`)
}

function buildText(code: string): string {
  return withNoReplyFooter([
    'Bonjour,',
    '',
    'Pour définir le mot de passe de votre compte Flowmerce, saisissez ce code :',
    '',
    code,
    '',
    'Ce code est valable 10 minutes.',
    '',
    "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre compte reste inchangé.",
    '',
    "L'équipe Flowmerce",
  ].join('\n'))
}

function buildHtml(code: string): string {
  return `<!DOCTYPE html>
<html lang="fr">
<body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;">
    <tr><td style="padding:32px;">
      <h1 style="margin:0 0 16px;font-size:20px;">Définir votre mot de passe</h1>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">
        Pour définir le mot de passe de votre compte Flowmerce, saisissez ce code :
      </p>
      <p style="margin:0 0 16px;font-size:32px;font-weight:bold;letter-spacing:8px;text-align:center;">${code}</p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">Ce code est valable 10 minutes.</p>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#71717a;">
        Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre compte reste inchangé.
      </p>
      <p style="margin:12px 0 0;font-size:12px;line-height:1.5;color:#71717a;">${NO_REPLY_FOOTER_HTML}</p>
    </td></tr>
  </table>
</body>
</html>`
}

export async function sendPasswordSetupCode(userId: string, ip: string | null): Promise<SendPasswordSetupCodeResult> {
  const user = await prisma.user.findUnique({
    where:  { id: userId },
    select: { id: true, email: true, password: true, role: true, vendor: { select: { id: true } } },
  })
  // Seuls les comptes vendeurs sans mot de passe en définissent un ici.
  if (!user || user.password !== null || user.role === 'ADMIN') return { ok: false, code: 'not_applicable' }

  if (!(await checkRateLimit(`partners:password-code:${userId}`, SEND_MAX, SEND_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }

  const code = generateEmailCode()
  // Conditionné à `password: null` : rien n'est envoyé si un mot de passe a
  // été défini entre-temps.
  const stored = await prisma.user.updateMany({
    where: { id: userId, password: null },
    data:  {
      passwordSetupCodeHash:      setupCodeHash(userId, code),
      passwordSetupCodeExpiresAt: new Date(Date.now() + PASSWORD_SETUP_CODE_TTL_MS),
      passwordSetupCodeAttempts:  0,
    },
  })
  if (stored.count !== 1) return { ok: false, code: 'not_applicable' }

  try {
    await sendPartnerEmail(user.email, SUBJECT, buildText(code), buildHtml(code))
  } catch {
    log.error('partners.password_code_send_error', { userId })
    return { ok: false, code: 'send_failed' }
  }

  await recordAudit({
    action:    'EMAIL_CODE_SENT',
    actorType: 'SYSTEM',
    vendorId:  user.vendor?.id,
    ip,
    metadata:  { purpose: 'password_setup', userId },
  })
  return { ok: true }
}

export async function verifyPasswordSetupCode(userId: string, code: string): Promise<VerifyPasswordSetupCodeResult> {
  // Réservation atomique d'un essai : au-delà de 5, plus aucun essai possible.
  const reserved = await prisma.user.updateMany({
    where: { id: userId, passwordSetupCodeAttempts: { lt: MAX_ATTEMPTS } },
    data:  { passwordSetupCodeAttempts: { increment: 1 } },
  })
  if (reserved.count === 0) return { ok: false, code: 'too_many_attempts' }

  const user = await prisma.user.findUnique({
    where:  { id: userId },
    select: { passwordSetupCodeHash: true, passwordSetupCodeExpiresAt: true },
  })
  if (!user?.passwordSetupCodeHash || !user.passwordSetupCodeExpiresAt
    || user.passwordSetupCodeExpiresAt.getTime() <= Date.now()) {
    return { ok: false, code: 'expired_code' }
  }

  if (!/^\d{6}$/.test(code) || !safeEqual(setupCodeHash(userId, code), user.passwordSetupCodeHash)) {
    return { ok: false, code: 'invalid_code' }
  }
  return { ok: true }
}
