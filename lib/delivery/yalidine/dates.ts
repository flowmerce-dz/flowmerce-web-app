// lib/delivery/yalidine/dates.ts — Flowmerce
//
// Dates Yalidine au format `YYYY-MM-DD HH:MM:SS` (doc §5), sans fuseau
// horaire. Lues à l'heure d'Alger (UTC+1, pas d'heure d'été) — supposé : la
// doc ne précise pas le fuseau. Un fuseau explicite (Z ou ±hh:mm), s'il
// apparaît, est respecté.

const RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?(Z|[+-]\d{2}:?\d{2})?$/

const ALGIERS_OFFSET = '+01:00'

/** Date Yalidine → Date. Vide ou illisible : null. */
export function parseYalidineDate(raw: string | null | undefined): Date | null {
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
