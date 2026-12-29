'use server'

// Actions de /mes-retours : code par e-mail, vérification, déconnexion.
// Aucune ne révèle si une adresse a des retours : le code est créé et envoyé
// après la réponse (`after()`), qui est la même pour toute adresse valide.
// Erreurs inattendues attrapées ici, journalisées sans adresse ni code.

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { log } from '@/lib/logger'
import { escapeHtml, NO_REPLY_FOOTER_HTML, sendEmail, withNoReplyFooter } from '@/lib/email'
import {
  endCustomerSession,
  requestCustomerCode,
  verifyCustomerCode,
  type CodeMail,
  type RequestCodeResult,
  type VerifyCodeResult,
} from '@/lib/customer-history'
import { CUSTOMER_SESSION_COOKIE, clientIpFrom, customerSessionCookieOptions } from './session-cookie'

export type AccessResult = { ok: true } | { ok: false; error: string }

type ErrorCode =
  | Extract<RequestCodeResult, { ok: false }>['code']
  | Extract<VerifyCodeResult, { ok: false }>['code']

const ERRORS: Record<ErrorCode, string> = {
  invalid_email:     'Saisissez une adresse e-mail valide.',
  rate_limited:      'Trop de demandes. Réessayez dans quelques minutes.',
  invalid_code:      'Code incorrect ou expiré.',
  too_many_attempts: 'Trop d’essais. Demandez un nouveau code plus tard.',
}

const UNEXPECTED = 'Service temporairement indisponible. Réessayez.'

const MAIL = {
  subject:   'Votre code d’accès à vos retours Flowmerce',
  greeting:  'Bonjour,',
  intro:     'Voici votre code pour consulter l’historique de vos retours :',
  validity:  'Ce code est valable 10 minutes.',
  ignore:    'Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.',
  signature: 'L’équipe Flowmerce',
}

function codeMail(code: string): Omit<CodeMail, 'to'> {
  return {
    subject: MAIL.subject,
    text: withNoReplyFooter([
      MAIL.greeting, '', MAIL.intro, '', code, '', MAIL.validity, '', MAIL.ignore, '', MAIL.signature,
    ].join('\n')),
    html: `<!DOCTYPE html>
<html lang="fr">
<body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;">
    <tr><td style="padding:32px;">
      <p style="margin:0 0 12px;font-size:14px;">${escapeHtml(MAIL.greeting)}</p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">${escapeHtml(MAIL.intro)}</p>
      <p style="margin:0 0 16px;font-size:32px;font-weight:bold;letter-spacing:8px;text-align:center;">${code}</p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">${escapeHtml(MAIL.validity)}</p>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#71717a;">${escapeHtml(MAIL.ignore)}</p>
      <p style="margin:12px 0 0;font-size:12px;line-height:1.5;color:#71717a;">${NO_REPLY_FOOTER_HTML}</p>
    </td></tr>
  </table>
</body>
</html>`,
  }
}

/**
 * Seul point d'envoi du code : destinataire, le client final.
 * Soumis à l'interrupteur des envois au client (lib/notifications-switch.ts).
 */
async function sendCodeMail(m: CodeMail): Promise<void> {
  await sendEmail({ to: m.to, subject: m.subject, text: m.text, html: m.html, audience: 'customer' })
}

export async function requestCodeAction(email: string): Promise<AccessResult> {
  try {
    const result = await requestCustomerCode(email, clientIpFrom(await headers()), {
      defer: (task) => after(task),
      send:  sendCodeMail,
      texts: codeMail,
    })
    return result.ok ? { ok: true } : { ok: false, error: ERRORS[result.code] }
  } catch (err) {
    log.error('customer_history.request_code_error', { err: err instanceof Error ? err.name : 'unknown' })
    return { ok: false, error: UNEXPECTED }
  }
}

export async function verifyCodeAction(email: string, code: string): Promise<AccessResult> {
  try {
    const result = await verifyCustomerCode(email, code, clientIpFrom(await headers()))
    if (!result.ok) return { ok: false, error: ERRORS[result.code] }
    ;(await cookies()).set(CUSTOMER_SESSION_COOKIE, result.sessionToken, customerSessionCookieOptions)
    return { ok: true }
  } catch (err) {
    log.error('customer_history.verify_code_error', { err: err instanceof Error ? err.name : 'unknown' })
    return { ok: false, error: UNEXPECTED }
  }
}

export async function logoutAction(): Promise<void> {
  const jar = await cookies()
  try {
    await endCustomerSession(jar.get(CUSTOMER_SESSION_COOKIE)?.value)
  } catch (err) {
    log.error('customer_history.logout_error', { err: err instanceof Error ? err.name : 'unknown' })
  }
  jar.delete({ name: CUSTOMER_SESSION_COOKIE, path: customerSessionCookieOptions.path })
  redirect('/mes-retours')
}
