// Validation des redirect_uri des plateformes partenaires.

export type RedirectEnv = 'production' | 'development' | 'test'

export type RedirectCheck = { ok: true; uri: string } | { ok: false; reason: string }

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

/**
 * Valide une URI à l'enregistrement. Retourne l'URI inchangée si elle est
 * valide (aucune normalisation : la comparaison ultérieure est exacte).
 */
export function normalizeRedirectUriForRegistration(uri: string, env: RedirectEnv): RedirectCheck {
  let u: URL
  try {
    u = new URL(uri)
  } catch {
    return { ok: false, reason: 'URI invalide' }
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { ok: false, reason: 'Schéma non autorisé' }
  }
  if (u.hash || uri.includes('#')) return { ok: false, reason: 'Fragment interdit' }
  if (u.username || u.password) return { ok: false, reason: 'Identifiants interdits dans l\'URI' }
  if (u.protocol === 'http:' && !(env !== 'production' && LOCAL_HOSTS.has(u.hostname))) {
    return { ok: false, reason: 'HTTPS requis' }
  }
  return { ok: true, uri }
}

/** Égalité exacte de chaînes avec une URI enregistrée. */
export function isRegisteredRedirectUri(uri: string, registered: readonly string[]): boolean {
  return registered.includes(uri)
}
