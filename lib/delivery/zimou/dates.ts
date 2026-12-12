// lib/delivery/zimou/dates.ts — Flowmerce
//
// Dates Zimou Express. La doc annonce de l'ISO 8601 UTC en général, sauf
// l'historique des colis (`created_at` de /histories) au format
// `Y-m-d H:i:s` SANS fuseau.
//
// Fuseau supposé pour une date sans fuseau : heure d'Alger (UTC+1, pas
// d'heure d'été), comme les dates des webhooks Zimou (`+01:00`). La doc ne le
// précise pas pour l'historique. Un fuseau explicite (Z ou ±hh:mm) est
// toujours respecté.

const RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/

/** Fuseau supposé des dates sans fuseau (voir en-tête). */
const ALGIERS_OFFSET = '+01:00'

/** Date Zimou → Date. Vide ou illisible : null. */
export function parseZimouDate(raw: string | null | undefined): Date | null {
  const m = raw?.trim().match(RE)
  if (!m) return null
  const [, y, mo, d, h = '00', mi = '00', sec = '00', tz] = m
  const zone = !tz ? ALGIERS_OFFSET : tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}${zone}`)
  if (Number.isNaN(date.getTime())) return null

  // `Date` reporte silencieusement un 30 février au 2 mars : les composantes
  // relues à l'heure d'Alger doivent être celles qui ont été écrites.
  if (!tz) {
    const local = new Date(date.getTime() + 60 * 60_000).toISOString().slice(0, 19)
    if (local !== `${y}-${mo}-${d}T${h}:${mi}:${sec}`) return null
  }
  return date
}
