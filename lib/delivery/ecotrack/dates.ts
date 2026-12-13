// lib/delivery/ecotrack/dates.ts — Flowmerce
//
// Dates Ecotrack. La doc (docs/livraison/ecotrack-api.md §6) donne, pour
// chaque activité de l'historique, un champ `date` et un champ `time`, sans
// en préciser le format ni le fuseau. `created_at` (get/orders) n'est pas
// décrit non plus.
//
// Suppositions (à confirmer sur un vrai colis) :
//   · date `AAAA-MM-JJ` (ou `JJ-MM-AAAA`, `JJ/MM/AAAA`), heure `HH:MM[:SS]` ;
//   · sans fuseau : heure d'Alger (UTC+1, pas d'heure d'été). Un fuseau
//     explicite (Z ou ±hh:mm) est toujours respecté.
// Une date illisible donne null : l'entrée est écartée, jamais inventée.

const ALGIERS_OFFSET_MIN = 60

const ISO_RE  = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/
const DMY_RE  = /^(\d{2})[-/](\d{2})[-/](\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/

function build(y: string, mo: string, d: string, h = '00', mi = '00', sec = '00', tz?: string): Date | null {
  const zone = !tz ? '+01:00' : tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}${zone}`)
  if (Number.isNaN(date.getTime())) return null
  // `Date` reporte un 30 février au 2 mars : les composantes relues doivent
  // être celles qui ont été écrites (contrôle fait à l'heure d'Alger).
  if (!tz) {
    const local = new Date(date.getTime() + ALGIERS_OFFSET_MIN * 60_000).toISOString().slice(0, 19)
    if (local !== `${y}-${mo}-${d}T${h}:${mi}:${sec}`) return null
  }
  return date
}

/** Date (avec heure éventuelle) Ecotrack → Date. Vide ou illisible : null. */
export function parseEcotrackDate(raw: string | null | undefined): Date | null {
  const v = raw?.trim()
  if (!v) return null
  const iso = v.match(ISO_RE)
  if (iso) {
    const [, y, mo, d, h, mi, sec, tz] = iso
    return build(y, mo, d, h, mi, sec, tz)
  }
  const dmy = v.match(DMY_RE)
  if (dmy) {
    const [, d, mo, y, h, mi, sec] = dmy
    return build(y, mo, d, h, mi, sec)
  }
  return null
}

/** Activité : `date` + `time` séparés. Heure absente ou illisible : la date seule. */
export function parseEcotrackActivityDate(date: string | null | undefined, time: string | null | undefined): Date | null {
  const d = date?.trim()
  if (!d) return null
  const t = time?.trim()
  if (t && TIME_RE.test(t) && !/[ T]\d{2}:\d{2}/.test(d)) {
    const withTime = parseEcotrackDate(`${d} ${t}`)
    if (withTime) return withTime
  }
  return parseEcotrackDate(d)
}

/** Date `AAAA-MM-JJ` du jour à Alger, décalée de `days` jours (filtres de get/orders). */
export function algiersDay(now: Date, days = 0): string {
  return new Date(now.getTime() + ALGIERS_OFFSET_MIN * 60_000 + days * 86_400_000).toISOString().slice(0, 10)
}
