import { env } from '@/lib/env'
import { log } from '@/lib/logger'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Date (YYYY-MM-DD) jusqu'à laquelle la connexion partenaire est gratuite.
 * Renvoie null si le réglage est absent ou invalide : le format n'est vérifié
 * qu'ici, jamais au démarrage, pour ne pas empêcher l'application de démarrer.
 */
export function getFreeUntil(): string | null {
  const raw = env.FREE_UNTIL
  if (!raw) return null

  const d = new Date(`${raw}T00:00:00Z`)
  const valid =
    ISO_DATE.test(raw) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === raw
  if (!valid) {
    log.warn('partners.free_until_invalid')
    return null
  }
  return raw
}
