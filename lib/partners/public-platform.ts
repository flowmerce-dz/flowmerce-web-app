// Plateforme publique : extension distribuée aux marchands (WooCommerce). Elle ne peut
// garder aucun secret ; PKCE prouve que l'échange vient de celui qui a fait la demande.
// Adresse de base lue dans process.env : `@/lib/env` lève une erreur dans les tests sans configuration.

export const STORE_RETURN_PATH = '/connect/retour-boutique'

const HOST = /^(?=.*[a-z])[a-z0-9-]+(\.[a-z0-9-]+)+$/
const DIR = /^(\/[A-Za-z0-9._~-]+)*$/
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

function storeReturnUri(): string | null {
  const base = process.env.NEXT_PUBLIC_BASE_URL
  return base ? new URL(STORE_RETURN_PATH, base).toString() : null
}

/**
 * Vrai si la page relais est la SEULE adresse enregistrée : l'ajouter à une autre
 * plateforme ne lui retire donc pas son secret. Seuls les admins enregistrent ces adresses.
 */
export function isPublicPlatform(registered: readonly string[] | undefined): boolean {
  const uri = storeReturnUri()
  return uri !== null && registered?.length === 1 && registered[0] === uri
}

export type StoreAddress = { storeUrl: string; origin: string }

/**
 * Lit `<hôte[:port][/chemin]>~<22 caractères aléatoires>`. Forme canonique exigée :
 * l'adresse montrée au vendeur est exactement celle qui recevra le code.
 */
export function parseStoreId(raw: string, production = process.env.NODE_ENV === 'production'): StoreAddress | null {
  const address = raw.length <= 128 ? /^(.+)~[A-Za-z0-9_-]{22}$/.exec(raw)?.[1] : undefined
  if (!address) return null
  const read = (scheme: 'https' | 'http') => {
    try { return new URL(`${scheme}://${address}`) } catch { return null }
  }
  let u = read('https')
  const local = !production && u !== null && LOCAL_HOSTS.has(u.hostname)
  if (local) u = read('http')
  if (!u || u.username || u.password || u.search || u.hash) return null
  const dir = u.pathname === '/' ? '' : u.pathname
  if (u.host + dir !== address || !DIR.test(dir) || (!local && !HOST.test(u.hostname))) return null
  return { storeUrl: u.origin + dir, origin: u.origin }
}

/** Page relais, paramètres dans le fragment : jamais envoyés à un serveur ni journalisés. */
export function storeReturnUrl(redirectUri: string, origin: string, params: Record<string, string>): string {
  const url = new URL(redirectUri)
  url.hash = new URLSearchParams({ ...params, boutique: origin }).toString()
  return url.toString()
}
