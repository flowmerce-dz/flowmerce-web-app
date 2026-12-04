// instrumentation.ts — Flowmerce
//
// Exécuté une fois au démarrage de chaque instance serveur Next.js.
//
// Contrôle de la configuration SMTP : une variable manquante est signalée dès
// le démarrage, en la nommant, au lieu d'apparaître seulement au premier envoi
// sous la forme d'un « ECONNREFUSED 127.0.0.1:465 ». L'application démarre
// quand même : sans SMTP, seuls les emails échouent.

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  const { readSmtpConfig } = await import('./lib/smtp-config')
  const result = readSmtpConfig()
  if (!result.ok) {
    const { log } = await import('./lib/logger')
    log.error('email.config_invalid', { problems: result.problems })
  }
}
