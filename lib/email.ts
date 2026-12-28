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
import {
  notificationAllowed,
  NotificationsDisabledError,
  type NotificationAudience,
} from '@/lib/notifications-switch'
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
  /**
   * Destinataire : client final, marchand ou équipe Flowmerce. Obligatoire :
   * les envois au client final sont soumis à lib/notifications-switch.ts.
   */
  audience:     NotificationAudience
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
  audience,
}: SendEmailInput): Promise<void> {
  // Envoi au client final coupé (lib/notifications-switch.ts) : rien ne part.
  // L'erreur est levée, et non avalée, pour qu'aucun appelant ne croie
  // l'e-mail envoyé.
  if (!notificationAllowed(audience)) {
    log.info('notifications.disabled', { channel: 'email', audience, subject })
    throw new NotificationsDisabledError()
  }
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
    // Adresse d'un client final jamais journalisée (donnée personnelle).
    log.error('email.send_error', { ...(audience === 'customer' ? {} : { to }), audience, subject, err: String(err) })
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
