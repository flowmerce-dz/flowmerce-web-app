// Destination après connexion. Fonctions pures, utilisables côté client (page
// de connexion) et côté serveur (loginAction, qui revalide).
//
// Une seule forme : une page du tableau de bord vendeur, par exemple le lien
// d'une notification (e-mail, Telegram) vers une réclamation, ouvert sans
// session. Chemin interne exact, sans paramètre ni encodage : aucun site
// extérieur, aucun `//hôte`, aucune traversée.

const DASHBOARD_CALLBACK = /^\/dashboard(?:\/[A-Za-z0-9_-]+)*$/

export function safeLoginCallback(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw === '') return null
  return DASHBOARD_CALLBACK.test(raw) ? raw : null
}

/**
 * `callbackUrl` posé par le proxy NextAuth est une URL absolue : elle n'est
 * retenue que si elle est de même origine, ramenée à son chemin, puis revalidée.
 */
export function toLoginCallback(raw: string | null | undefined, origin: string): string | null {
  if (typeof raw !== 'string' || raw === '') return null
  if (raw.startsWith('/')) return safeLoginCallback(raw)
  try {
    const url = new URL(raw)
    if (url.origin !== origin) return null
    return safeLoginCallback(`${url.pathname}${url.search}`)
  } catch {
    return null
  }
}
