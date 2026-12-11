// lib/delivery/config.ts — Flowmerce
//
// Réglages des opérations logistiques, lus dans process.env à chaque appel
// (testables avec vi.stubEnv, sans dépendre du schéma strict de lib/env).
//
//   PUBLIC_WEBHOOK_BASE_URL      adresse publique de l'application, vue par le
//                                transporteur : ses webhooks visent
//                                `${PUBLIC_WEBHOOK_BASE_URL}/api/webhooks/zr/<intégration>`.
//                                Absente ou invalide : le suivi automatique
//                                reste indisponible, rien d'autre ne change.
//   ZR_DEFAULT_PARCEL_WEIGHT_KG  poids déclaré quand le colis d'origine n'en
//                                porte pas (1 kg par défaut).

const DEFAULT_WEIGHT_KG = 1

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

/**
 * URL du webhook ZR Express d'une intégration ; null si la base publique n'est
 * pas configurée. L'identifiant de l'intégration y figure : il désigne le
 * secret à utiliser, mais n'est PAS une preuve d'authenticité (seule la
 * signature Svix l'est).
 */
export function zrWebhookUrl(integrationId: string): string | null {
  const base = publicWebhookBaseUrl()
  return base ? `${base}/api/webhooks/zr/${encodeURIComponent(integrationId)}` : null
}

/** Poids par défaut d'un colis, en kg : nombre strictement positif, sinon 1. */
export function defaultParcelWeightKg(): number {
  const raw = process.env.ZR_DEFAULT_PARCEL_WEIGHT_KG?.trim()
  const n   = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n > 0 && n <= 1000 ? n : DEFAULT_WEIGHT_KG
}
