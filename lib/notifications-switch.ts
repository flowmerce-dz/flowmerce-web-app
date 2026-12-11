// lib/notifications-switch.ts — Flowmerce
//
// Interrupteur des envois au CLIENT FINAL (e-mail, WhatsApp, Telegram). Les
// envois au marchand et à l'équipe Flowmerce n'en dépendent jamais.
//
// Il est vérifié au plus bas niveau, dans les trois fonctions qui envoient
// réellement (lib/email.ts, lib/whatsapp/client.ts, lib/telegram/client.ts) :
// chacune connaît son destinataire (`audience` de l'e-mail et du message
// WhatsApp, bot Telegram), et aucun appelant ne peut contourner l'interrupteur.
//
// CUSTOMER_NOTIFICATIONS_ENABLED :
//   · "true"  → envois au client final actifs, quel que soit l'environnement ;
//   · "false" → coupés, quel que soit l'environnement ;
//   · absente ou autre valeur → actifs seulement en production.
//
// « Production » : le déploiement de production Vercel (VERCEL_ENV), ou, hors
// Vercel, NODE_ENV=production. Développement local, tests et déploiements de
// preview n'écrivent donc à aucun client réel par défaut, même branchés sur
// des commandes réelles.
//
// Lu dans process.env à chaque appel (pas de dépendance au schéma de lib/env).

/** Destinataire d'un envoi. Seul `customer` est soumis à l'interrupteur. */
export type NotificationAudience = 'customer' | 'vendor' | 'team'

function isProductionDeployment(): boolean {
  const vercelEnv = process.env.VERCEL_ENV
  if (vercelEnv) return vercelEnv === 'production'
  return process.env.NODE_ENV === 'production'
}

export function customerNotificationsEnabled(): boolean {
  const value = process.env.CUSTOMER_NOTIFICATIONS_ENABLED
  if (value === 'true')  return true
  if (value === 'false') return false
  return isProductionDeployment()
}

/** Vrai si un envoi à ce destinataire peut partir. */
export function notificationAllowed(audience: NotificationAudience): boolean {
  return audience !== 'customer' || customerNotificationsEnabled()
}

/** Levée par `sendEmail` quand l'envoi au client final est coupé. */
export class NotificationsDisabledError extends Error {
  constructor() {
    super('Envois au client final désactivés (CUSTOMER_NOTIFICATIONS_ENABLED).')
    this.name = 'NotificationsDisabledError'
  }
}

/** Code d'erreur reporté par WhatsApp, Telegram et le journal des notifications. */
export const NOTIFICATIONS_DISABLED = 'notifications_disabled'
