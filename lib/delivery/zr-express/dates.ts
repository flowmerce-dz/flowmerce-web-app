// lib/delivery/zr-express/dates.ts — Flowmerce
//
// Lecture des dates renvoyées par ZR Express (colis, webhooks). Fonction pure.

// ZR renvoie ses dates sans fuseau horaire et avec 7 décimales, par exemple
// « 2026-12-06T11:38:28.9695845 ». `new Date()` lirait une telle chaîne dans
// le fuseau du serveur, et toutes les implémentations n'acceptent pas plus de
// 3 décimales. D'où un format explicite : fraction ramenée à la milliseconde
// (tronquée, pas arrondie), puis lecture en UTC. Un fuseau explicite (Z ou
// ±hh:mm), s'il apparaît un jour, est respecté.
const ZR_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:?\d{2})?$/

/** Date ZR → Date. Vide ou illisible : null (traitée comme absente). */
export function parseZrDate(raw: string | null | undefined): Date | null {
  const m = raw?.trim().match(ZR_DATE_RE)
  if (!m) return null
  const [, y, mo, d, h = '00', mi = '00', sec = '00', frac = '', tz] = m
  const ms   = frac.slice(0, 3).padEnd(3, '0')
  const zone = !tz || tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}.${ms}${zone}`)
  if (Number.isNaN(date.getTime())) return null

  // `Date` reporte silencieusement un 30 février au 2 mars : en UTC, les
  // composantes relues doivent être celles qui ont été écrites.
  if (zone === 'Z' && date.toISOString().slice(0, 19) !== `${y}-${mo}-${d}T${h}:${mi}:${sec}`) return null
  return date
}
