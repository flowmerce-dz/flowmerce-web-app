// Code de confirmation par e-mail (spec §7.B, état 3). Il prouve que la
// personne possède l'adresse déclarée par la plateforme, dans deux cas :
//   · compte vendeur existant SANS mot de passe : le code le rattache à la
//     demande (emailVerifiedUserId) ;
//   · aucun compte : le code est exigé AVANT la création (emailVerifiedAt),
//     pour qu'une plateforme ne puisse pas réserver le compte d'une adresse
//     qui n'est pas la sienne.
// Code à 6 chiffres, haché et lié à la demande, 10 min, 5 essais, 3 envois
// par demande / 15 min ; en plus, par compte (ou par adresse pour une
// création) : 5 envois et 10 vérifications par heure.
// Contre l'envoi en masse (une plateforme qui multiplierait les demandes vers
// des adresses différentes, ou un même poste) : au plus 100 envois par heure
// par plateforme et 20 par adresse IP, toutes adresses confondues.
// Le code brut ne figure que dans le corps de l'e-mail : jamais en journal,
// en audit ni en valeur de retour.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { findUsableConnectRequest } from './connect-requests'
import { findDeclaredAccount, isEmailCodeAccount } from './authorization'
import { generateEmailCode, hashToken, safeEqual } from './crypto'
import { recordAudit } from './audit'
import { NO_REPLY_FOOTER_HTML, withNoReplyFooter } from '@/lib/email'
import { sendPartnerEmail } from './mail'

export const EMAIL_CODE_TTL_MS = 600_000
const EMAIL_CODE_MAX_ATTEMPTS = 5
const EMAIL_CODE_SEND_MAX = 3
const EMAIL_CODE_SEND_WINDOW_MS = 900_000
// Par compte, toutes demandes confondues : 5 envois et 10 vérifications / heure.
const ACCOUNT_SEND_MAX = 5
const ACCOUNT_VERIFY_MAX = 10
const ACCOUNT_WINDOW_MS = 3_600_000
const PARTNER_SEND_MAX = 100
const IP_SEND_MAX = 20
const VOLUME_WINDOW_MS = 3_600_000

const SUBJECT = 'Votre code de confirmation Flowmerce'

/**
 * Destinataire du code : un compte existant sans mot de passe, ou une adresse
 * sans compte (création). `rateKey` : limites toutes demandes confondues ;
 * l'adresse n'y figure que hachée.
 */
type CodeTarget =
  | { kind: 'account'; accountId: string; vendorId: string | null; rateKey: string }
  | { kind: 'new'; rateKey: string }

async function findCodeTarget(email: string): Promise<CodeTarget | null> {
  const declared = await findDeclaredAccount(email)
  if (declared.kind === 'none') {
    return { kind: 'new', rateKey: `email:${hashToken(email.trim().toLowerCase())}` }
  }
  if (declared.kind === 'one' && isEmailCodeAccount(declared.account)) {
    const a = declared.account
    return { kind: 'account', accountId: a.id, vendorId: a.vendorId, rateKey: `user:${a.id}` }
  }
  return null
}

const targetVendorId = (t: CodeTarget) => (t.kind === 'account' ? t.vendorId ?? undefined : undefined)

export type SendEmailCodeResult =
  | { ok: true }
  | { ok: false; code: 'invalid_request' | 'rate_limited' | 'not_applicable' | 'send_failed' }

export type VerifyEmailCodeResult =
  | { ok: true }
  | { ok: false; code: 'invalid_request' | 'invalid_code' | 'expired_code' | 'too_many_attempts' }

/** Condensat lié à la demande : un code ne vaut que pour sa demande. */
function emailCodeHash(requestId: string, code: string): string {
  return hashToken(`${requestId}:${code}`)
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

type Purpose = 'link' | 'create'

function intro(purpose: Purpose, partnerName: string): string {
  return purpose === 'create'
    ? `Pour créer votre compte Flowmerce et autoriser ${partnerName} à y connecter votre boutique, saisissez ce code de confirmation :`
    : `Pour autoriser ${partnerName} à connecter votre boutique à Flowmerce, saisissez ce code de confirmation :`
}

function buildText(partnerName: string, code: string, purpose: Purpose): string {
  return withNoReplyFooter([
    'Bonjour,',
    '',
    intro(purpose, partnerName),
    '',
    code,
    '',
    'Ce code est valable 10 minutes.',
    '',
    "Vous recevez ce message car une demande de connexion a été faite avec votre adresse ; si vous n'êtes pas à l'origine de cette demande, ignorez ce message.",
    '',
    "L'équipe Flowmerce",
  ].join('\n'))
}

function buildHtml(partnerName: string, code: string, purpose: Purpose): string {
  const name = escapeHtml(partnerName)
  const action = purpose === 'create'
    ? `Pour créer votre compte Flowmerce et autoriser <strong>${name}</strong> à y connecter votre boutique, saisissez ce code :`
    : `Pour autoriser <strong>${name}</strong> à connecter votre boutique à Flowmerce, saisissez ce code :`
  return `<!DOCTYPE html>
<html lang="fr">
<body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;">
    <tr><td style="padding:32px;">
      <h1 style="margin:0 0 16px;font-size:20px;">Votre code de confirmation</h1>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">
        ${action}
      </p>
      <p style="margin:0 0 16px;font-size:32px;font-weight:bold;letter-spacing:8px;text-align:center;">${code}</p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">Ce code est valable 10 minutes.</p>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#71717a;">
        Vous recevez ce message car une demande de connexion a été faite avec votre adresse ;
        si vous n'êtes pas à l'origine de cette demande, ignorez ce message.
      </p>
      <p style="margin:12px 0 0;font-size:12px;line-height:1.5;color:#71717a;">${NO_REPLY_FOOTER_HTML}</p>
    </td></tr>
  </table>
</body>
</html>`
}

export async function sendEmailCode(rawToken: string, ip: string | null): Promise<SendEmailCodeResult> {
  const request = await findUsableConnectRequest(rawToken)
  if (!request) return { ok: false, code: 'invalid_request' }

  const target = await findCodeTarget(request.email)
  if (!target) return { ok: false, code: 'not_applicable' }

  // Limites par demande, puis par compte ou par adresse (toutes demandes
  // confondues : un partenaire ne peut pas multiplier les demandes pour
  // inonder une boîte ou deviner un code).
  if (!(await checkRateLimit(`partners:email-code:${request.id}`, EMAIL_CODE_SEND_MAX, EMAIL_CODE_SEND_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }
  if (!(await checkRateLimit(`partners:email-code-send-${target.rateKey}`, ACCOUNT_SEND_MAX, ACCOUNT_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }
  // L'IP avant la plateforme : une personne seule n'épuise pas le quota de toutes les boutiques.
  if (ip && !(await checkRateLimit(`partners:email-code-send-ip:${ip}`, IP_SEND_MAX, VOLUME_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }
  if (!(await checkRateLimit(`partners:email-code-send-partner:${request.partnerAppId}`, PARTNER_SEND_MAX, VOLUME_WINDOW_MS))) {
    log.warn('partners.email_code_partner_cap', { partnerAppId: request.partnerAppId })
    return { ok: false, code: 'rate_limited' }
  }
  const purpose: Purpose = target.kind === 'new' ? 'create' : 'link'

  const code = generateEmailCode()
  const stored = await prisma.partnerConnectRequest.updateMany({
    where: { id: request.id, usedAt: null },
    data:  {
      emailCodeHash:      emailCodeHash(request.id, code),
      emailCodeExpiresAt: new Date(Date.now() + EMAIL_CODE_TTL_MS),
      emailCodeAttempts:  0,
    },
  })
  if (stored.count !== 1) return { ok: false, code: 'invalid_request' }

  try {
    await sendPartnerEmail(
      request.email,
      SUBJECT,
      buildText(request.partnerApp.name, code, purpose),
      buildHtml(request.partnerApp.name, code, purpose),
    )
  } catch {
    log.error('partners.email_code_send_error', { requestId: request.id })
    return { ok: false, code: 'send_failed' }
  }

  await recordAudit({
    action:       'EMAIL_CODE_SENT',
    actorType:    'SYSTEM',
    partnerAppId: request.partnerAppId,
    vendorId:     targetVendorId(target),
    ip,
    metadata:     { requestId: request.id, purpose },
  })
  return { ok: true }
}

export async function verifyEmailCode(
  rawToken: string,
  code: string,
  ip: string | null = null,
): Promise<VerifyEmailCodeResult> {
  const request = await findUsableConnectRequest(rawToken)
  if (!request) return { ok: false, code: 'invalid_request' }

  const target = await findCodeTarget(request.email)
  if (!target) return { ok: false, code: 'invalid_request' }

  // Limite par compte ou par adresse, toutes demandes confondues. Atteinte :
  // ni essai de la demande consommé, ni ligne d'audit (pas d'écritures sans fin).
  if (!(await checkRateLimit(`partners:email-code-verify-${target.rateKey}`, ACCOUNT_VERIFY_MAX, ACCOUNT_WINDOW_MS))) {
    return { ok: false, code: 'too_many_attempts' }
  }

  const fail = async (
    result: 'invalid_code' | 'expired_code' | 'too_many_attempts',
    reason: 'wrong' | 'expired' | 'too_many_attempts',
  ): Promise<VerifyEmailCodeResult> => {
    await recordAudit({
      action:       'EMAIL_CODE_FAILED',
      actorType:    'VENDOR',
      partnerAppId: request.partnerAppId,
      vendorId:     targetVendorId(target),
      ip,
      metadata:     { requestId: request.id, reason },
    })
    return { ok: false, code: result }
  }

  // Réservation atomique d'un essai : au-delà de 5, plus aucun essai possible.
  const reserved = await prisma.partnerConnectRequest.updateMany({
    where: { id: request.id, emailCodeAttempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } },
    data:  { emailCodeAttempts: { increment: 1 } },
  })
  if (reserved.count === 0) return fail('too_many_attempts', 'too_many_attempts')

  if (!request.emailCodeHash || !request.emailCodeExpiresAt || request.emailCodeExpiresAt.getTime() <= Date.now()) {
    return fail('expired_code', 'expired')
  }

  if (!/^\d{6}$/.test(code) || !safeEqual(emailCodeHash(request.id, code), request.emailCodeHash)) {
    return fail('invalid_code', 'wrong')
  }

  // Compte existant : rattaché à la demande. Aucun compte : la possession de
  // l'adresse est horodatée ; la création se fera à l'autorisation.
  await prisma.partnerConnectRequest.update({
    where: { id: request.id },
    data:  target.kind === 'account'
      ? { emailVerifiedUserId: target.accountId, emailVerifiedAt: new Date() }
      : { emailVerifiedAt: new Date() },
  })
  await recordAudit({
    action:       'EMAIL_CODE_VERIFIED',
    actorType:    'VENDOR',
    actorId:      target.kind === 'account' ? target.accountId : undefined,
    partnerAppId: request.partnerAppId,
    vendorId:     targetVendorId(target),
    ip,
    metadata:     { requestId: request.id },
  })
  return { ok: true }
}
