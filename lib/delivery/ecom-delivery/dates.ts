// lib/delivery/ecom-delivery/dates.ts — Flowmerce
//
// Dates E-com Delivery : ISO 8601 avec un ESPACE à la place du « T » et un
// décalage explicite, `2026-09-19 14:20:44+01:00` (docs/livraison/ecom-delivery-api.md).
// Depuis la v2.131 le décalage est juste (+01:00, heure d'Algérie) ; il est
// toujours respecté. Sans décalage : heure d'Algérie (UTC+1, pas d'heure
// d'été). Une date illisible donne null : l'étape est écartée, jamais inventée.

const ALGIERS_OFFSET = '+01:00'

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/

/** Date E-com Delivery → Date. Vide ou illisible : null. */
export function parseEcomDate(raw: string | null | undefined): Date | null {
  const m = raw?.trim().match(DATE_RE)
  if (!m) return null
  const [, y, mo, d, h, mi, sec = '00', tz] = m
  // `Date` reporte un 30 février au 2 mars : le jour écrit doit exister.
  const day = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)))
  if (day.getUTCMonth() !== Number(mo) - 1 || day.getUTCDate() !== Number(d)) return null
  const zone = !tz ? ALGIERS_OFFSET : tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}${zone}`)
  return Number.isNaN(date.getTime()) ? null : date
}
