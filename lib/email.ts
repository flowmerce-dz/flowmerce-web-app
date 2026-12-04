// lib/email.ts — Flowmerce
//
// Point d'envoi unique des emails de l'application.
//
// Le transport SMTP est créé au premier envoi, une fois la configuration
// validée, puis réutilisé par tous les envois suivants.
//
// Variables d'environnement (validées par lib/smtp-config.ts) :
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS : serveur SMTP (connexion TLS)
//   MAIL_FROM                                  : expéditeur, ex. "Flowmerce" <contact@flowmerce-dz.com>

import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer'
import { log } from '@/lib/logger'
import { readSmtpConfig, smtpTransportOptions } from '@/lib/smtp-config'

const DEFAULT_REPLY_TO = 'contact@flowmerce-dz.com'

let transport: { transporter: Transporter; from: string } | null = null

/**
 * Renvoie le transport partagé, ou lève une erreur qui nomme chaque variable
 * manquante ou invalide — plutôt que de laisser nodemailer se rabattre sur
 * localhost:465.
 */
function getTransport(): { transporter: Transporter; from: string } {
  if (transport) return transport
  const result = readSmtpConfig()
  if (!result.ok) {
    throw new Error(`Configuration SMTP invalide : ${result.problems.join(', ')}`)
  }
  transport = {
    transporter: nodemailer.createTransport(smtpTransportOptions(result.config)),
    from:        result.config.from,
  }
  return transport
}

export interface SendEmailInput {
  to:           string
  subject:      string
  html:         string
  text?:        string
  replyTo?:     string
  /** Pièces jointes, notamment les images inline référencées par `cid:`. */
  attachments?: SendMailOptions['attachments']
}

/**
 * Envoie un email via le transport partagé.
 * En cas d'échec, l'erreur est loguée avec son contexte puis relancée :
 * c'est à l'appelant de décider si l'échec bloque sa requête.
 */
export async function sendEmail({
  to,
  subject,
  html,
  text,
  replyTo = DEFAULT_REPLY_TO,
  attachments,
}: SendEmailInput): Promise<void> {
  try {
    const { transporter, from } = getTransport()
    await transporter.sendMail({
      from,
      to,
      replyTo,
      subject,
      html,
      text,
      attachments,
    })
  } catch (err) {
    log.error('email.send_error', { to, subject, err: String(err) })
    throw err
  }
}

/** Échappe une valeur avant de l'insérer dans du HTML. */
export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
