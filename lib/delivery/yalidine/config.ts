// lib/delivery/yalidine/config.ts — Flowmerce
//
// Réglages de la famille Yalidine (Yalidine, Guepex), lus dans process.env à
// chaque appel (testables avec vi.stubEnv, sans dépendre du schéma strict de
// lib/env). Même principe que ZR Express (lib/delivery/zr-express/config.ts).
//
//   YALIDINE_DEFAULT_PARCEL_WEIGHT_KG
//        poids déclaré quand le colis d'origine n'en porte pas, ou porte 0
//        (1 kg par défaut).
//   YALIDINE_DEFAULT_PARCEL_DIMENSIONS_CM
//        dimensions déclarées (longueur x largeur x hauteur, en cm) quand le
//        colis d'origine n'en porte pas trois supérieures à 0 (30x20x10 par
//        défaut).
//
// Yalidine n'accepte que des ENTIERS (doc §3.1) : une valeur décimale est
// tenue pour invalide.

const DEFAULT_WEIGHT_KG = 1
const DEFAULT_DIMENSIONS_CM: YalidineDimensions = { length: 30, width: 20, height: 10 }

/** Dimensions d'un colis, en cm. */
export interface YalidineDimensions {
  length: number
  width:  number
  height: number
}

const isValid = (n: number) => Number.isInteger(n) && n > 0 && n <= 1000

/** Poids par défaut, en kg : entier de 1 à 1000, sinon 1. */
export function defaultYalidineWeightKg(): number {
  const n = Number((process.env.YALIDINE_DEFAULT_PARCEL_WEIGHT_KG ?? '').trim())
  return isValid(n) ? n : DEFAULT_WEIGHT_KG
}

/** Dimensions par défaut, en cm : `30x20x10`, trois entiers de 1 à 1000. Une seule invalide : 30x20x10. */
export function defaultYalidineDimensions(): YalidineDimensions {
  const parts = (process.env.YALIDINE_DEFAULT_PARCEL_DIMENSIONS_CM ?? '').toLowerCase().split('x').map((v) => Number(v.trim()))
  if (parts.length !== 3 || !parts.every(isValid)) return { ...DEFAULT_DIMENSIONS_CM }
  const [length, width, height] = parts
  return { length, width, height }
}
