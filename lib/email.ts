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
import { readSmtpConfig, REPLY_TO_ADDRESS, smtpTransportOptions } from '@/lib/smtp-config'

const DEFAULT_REPLY_TO = REPLY_TO_ADDRESS

/** Pied de page « envoi seul », repris par chaque gabarit (HTML et texte). */
export const NO_REPLY_NOTICE = 'Cet email est automatique, merci de ne pas y répondre.'
export const CONTACT_NOTICE  = `Une question ? ${REPLY_TO_ADDRESS}`

/** Les deux lignes, en HTML (le gabarit fournit la balise et son style). */
export const NO_REPLY_FOOTER_HTML =
  `${NO_REPLY_NOTICE}<br>${CONTACT_NOTICE.replace(' ?', '&nbsp;?')}`

/**
 * La même mention dans les trois langues des mails partenaires, à placer à la
 * suite du bloc de chaque langue.
 */
export const NO_REPLY_FOOTER_BY_LANG = {
  ar: ['هذا البريد الإلكتروني آلي، يُرجى عدم الرد عليه.', `هل لديكم سؤال؟ ${REPLY_TO_ADDRESS}`],
  en: ['This is an automated email, please do not reply.', `Any questions? ${REPLY_TO_ADDRESS}`],
  fr: [NO_REPLY_NOTICE, CONTACT_NOTICE],
} as const

/** Ajoute le pied de page à la fin d'une version texte. */
export function withNoReplyFooter(text: string): string {
  return `${text}\n\n${NO_REPLY_NOTICE}\n${CONTACT_NOTICE}`
}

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
  /**
   * Échec journalisé sans adresse ni message d'erreur (le SMTP y cite le
   * destinataire). Toujours le cas pour un client final.
   */
  privateLog?:  boolean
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
  privateLog = false,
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
    // Adresse d'un client final jamais journalisée (donnée personnelle), ni le
    // message d'erreur, où le SMTP la cite.
    const isPrivate = audience === 'customer' || privateLog
    log.error('email.send_error', {
      ...(isPrivate ? {} : { to }),
      audience,
      subject,
      err: isPrivate ? smtpErrorCode(err) : String(err),
    })
    throw err
  }
}

/** Code nodemailer (ex. EAUTH) ou nom de l'erreur, jamais son message. */
function smtpErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : err instanceof Error ? err.name : 'unknown'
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
