// Envoi des e-mails liés aux plateformes partenaires (code de confirmation).
// Destinataire : toujours le vendeur (`audience: 'vendor'`), jamais un client final.
// Transport partagé de lib/email.ts. Lève en cas d'échec : l'appelant décide
// de la réponse.

import { sendEmail } from '@/lib/email'

/** Boîte de l'équipe Flowmerce (comme app/api/waitlist) : alertes et réponses des partenaires. */
export const TEAM_INBOX = 'contact@flowmerce-dz.com'

export async function sendPartnerEmail(
  to: string,
  subject: string,
  text: string,
  html: string,
): Promise<void> {
  await sendEmail({ to, audience: 'vendor', subject, text, html })
}
