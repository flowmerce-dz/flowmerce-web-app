// lib/email.ts — Flowmerce
//
// Point d'envoi unique des emails de l'application.
//
// Le transport SMTP est créé une seule fois, au chargement du module, et
// réutilisé par tous les envois.
//
// Variables d'environnement :
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS : serveur SMTP (connexion TLS)
//   MAIL_FROM                                  : expéditeur, ex. "Flowmerce" <contact@flowmerce-dz.com>

import nodemailer, { type SendMailOptions } from 'nodemailer'
import { log } from '@/lib/logger'

const DEFAULT_REPLY_TO = 'contact@flowmerce-dz.com'

const transporter = nodemailer.createTransport({
  host:   process.env.SMTP_HOST,
  port:   Number(process.env.SMTP_PORT),
  secure: true,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
})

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
    await transporter.sendMail({
      from: process.env.MAIL_FROM,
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
