// lib/delivery/config.ts — Flowmerce
//
// Réglages communs aux transporteurs, lus dans process.env à chaque appel
// (testables avec vi.stubEnv, sans dépendre du schéma strict de lib/env).
//
//   PUBLIC_WEBHOOK_BASE_URL      adresse publique de l'application, vue par le
//                                transporteur : ses webhooks visent
//                                `${PUBLIC_WEBHOOK_BASE_URL}/api/webhooks/<transporteur>/<intégration>`.
//                                Absente ou invalide : le suivi automatique
//                                reste indisponible, rien d'autre ne change.
//
// Réglages propres à un transporteur : lib/delivery/<transporteur>/config.ts.

/** Base publique des webhooks, sans « / » final ; null si absente ou invalide. */
export function publicWebhookBaseUrl(): string | null {
  const raw = process.env.PUBLIC_WEBHOOK_BASE_URL?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (url.search || url.hash) return null
    return url.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}
