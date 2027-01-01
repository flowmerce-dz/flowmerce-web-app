// lib/phone.ts — Flowmerce
//
// Comparaison des téléphones de clients. Fonctions pures, sans dépendance : elles
// servent à reconnaître un même numéro écrit de plusieurs façons, jamais à changer
// un numéro affiché ou envoyé à un transporteur.

/**
 * Numéro international en chiffres seuls, indicatif pays inclus.
 * Un numéro local à 10 chiffres commençant par 0 est considéré algérien.
 * Renvoie `null` si le résultat n'a pas la longueur d'un numéro international.
 */
export function normalizeInternationalPhone(raw: string | null | undefined): string | null {
  if (!raw) return null
  let digits = raw.replace(/[\s.\-()]/g, '')

  if (digits.startsWith('+'))       digits = digits.slice(1)
  else if (digits.startsWith('00')) digits = digits.slice(2)
  else if (/^0\d{9}$/.test(digits)) digits = `213${digits.slice(1)}`

  // « +213 0555… » : le 0 national saisi après l'indicatif n'existe pas en
  // numérotation internationale — sans ce retrait, le numéro paraît valide
  // (13 chiffres) mais n'atteint personne.
  if (/^2130\d{9}$/.test(digits)) digits = `213${digits.slice(4)}`

  return /^\d{10,15}$/.test(digits) ? digits : null
}

/**
 * Forme de comparaison d'un numéro : deux écritures du même numéro donnent la
 * même clé. Un numéro qui n'est pas international reste comparé à ses seuls
 * chiffres. `null` sans aucun chiffre.
 */
export function phoneIdentity(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '')
  if (!digits) return null
  return normalizeInternationalPhone(raw) ?? normalizeInternationalPhone(digits) ?? digits
}

/**
 * Écritures possibles d'une clé, comparées aux numéros enregistrés débarrassés
 * de tout sauf les chiffres (« 0555 12 34 56 », « +213 555… »).
 */
export function phoneDigitVariants(identity: string): string[] {
  const variants = new Set([identity, `00${identity}`])
  if (identity.startsWith('213') && identity.length === 12) {
    const national = identity.slice(3)
    variants.add(`0${national}`).add(`2130${national}`).add(`002130${national}`)
  }
  return [...variants]
}

/**
 * Numéro complet, pour une saisie faite à la main : indicatif compris, sans 0 en
 * tête, et de la bonne longueur s'il est algérien. Un chiffre en trop désignerait
 * un autre client.
 */
export function isCompletePhone(raw: string | null | undefined): boolean {
  const phone = normalizeInternationalPhone(raw)
  if (!phone || phone.startsWith('0')) return false
  return !phone.startsWith('213') || /^213[1-9]\d{7,8}$/.test(phone)
}
