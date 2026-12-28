// lib/delivery/noest/dates.ts — Flowmerce
//
// Dates NOEST (docs/livraison/noest-api.md §0, test réel du 15/12/2026) :
//   · `activity[].date` : `2026-12-15 15:17:02`, SANS fuseau, en heure
//     d'Algérie (Africa/Algiers, UTC+1 toute l'année, pas d'heure d'été) ;
//   · `created_at` : `2026-12-15T14:17:02.000000Z`, en UTC.
// Un fuseau explicite (Z ou ±hh:mm) est toujours respecté. Une date illisible
// donne null : l'entrée est écartée, jamais inventée.

/** Africa/Algiers : UTC+1, sans heure d'été. */
const ALGIERS_OFFSET = '+01:00'
const ALGIERS_OFFSET_MS = 60 * 60_000

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/

/** Date NOEST → Date. Sans fuseau : heure d'Alger. Vide ou illisible : null. */
export function parseNoestDate(raw: string | null | undefined): Date | null {
  const v = raw?.trim()
  if (!v) return null
  const m = v.match(DATE_RE)
  if (!m) return null
  const [, y, mo, d, h = '00', mi = '00', sec = '00', tz] = m
  const zone = !tz ? ALGIERS_OFFSET : tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}${zone}`)
  if (Number.isNaN(date.getTime())) return null
  // `Date` reporte un 30 février au 2 mars : les composantes relues à l'heure
  // d'Alger doivent être celles qui ont été écrites.
  if (!tz) {
    const local = new Date(date.getTime() + ALGIERS_OFFSET_MS).toISOString().slice(0, 19)
    if (local !== `${y}-${mo}-${d}T${h}:${mi}:${sec}`) return null
  }
  return date
}
