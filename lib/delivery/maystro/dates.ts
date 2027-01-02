// lib/delivery/maystro/dates.ts — Flowmerce
//
// Dates Maystro Delivery : ISO 8601 avec microsecondes et décalage,
// `2026-03-14T15:42:10.512000+01:00` (docs/livraison/maystro-api.md). Le
// décalage est respecté ; absent, heure d'Algérie (UTC+1, pas d'heure d'été).
// Une date illisible donne null : l'étape est écartée, jamais inventée.

const ALGIERS_OFFSET = '+01:00'

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?$/

/** Date Maystro → Date, à la milliseconde. Vide ou illisible : null. */
export function parseMaystroDate(raw: string | null | undefined): Date | null {
  const m = raw?.trim().match(DATE_RE)
  if (!m) return null
  const [, y, mo, d, h, mi, s, fraction = '', zone = ALGIERS_OFFSET] = m
  // `Date` reporte un 30 février au 2 mars : le jour écrit doit exister.
  const day = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)))
  if (day.getUTCMonth() !== Number(mo) - 1 || day.getUTCDate() !== Number(d)) return null
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}.${fraction.slice(0, 3).padEnd(3, '0')}${zone}`)
  return Number.isNaN(date.getTime()) ? null : date
}
