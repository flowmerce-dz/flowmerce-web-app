// lib/delivery/zr-express/config.ts — Flowmerce
//
// Réglages propres à ZR Express, lus dans process.env à chaque appel
// (testables avec vi.stubEnv, sans dépendre du schéma strict de lib/env).
//
//   ZR_DEFAULT_PARCEL_WEIGHT_KG  poids déclaré quand le colis d'origine n'en
//                                porte pas (1 kg par défaut).
//   ZR_DEFAULT_PARCEL_DIMENSIONS_CM
//                                dimensions déclarées (longueur x largeur x
//                                hauteur, en cm) quand ni le catalogue ni le
//                                colis d'origine n'en portent (30x20x10 par
//                                défaut).
//
// L'URL des webhooks repose sur PUBLIC_WEBHOOK_BASE_URL (lib/delivery/config).

import { publicWebhookBaseUrl } from '@/lib/delivery/config'

const DEFAULT_WEIGHT_KG = 1
const DEFAULT_DIMENSIONS_CM: ParcelDimensions = { length: 30, width: 20, height: 10 }

/** Dimensions d'un colis, en cm. */
export interface ParcelDimensions {
  length: number
  width:  number
  height: number
}

/**
 * URL du webhook ZR Express d'une intégration ; null si la base publique n'est
 * pas configurée. L'identifiant de l'intégration y figure : il désigne le
 * secret à utiliser, mais n'est PAS une preuve d'authenticité (seule la
 * signature Svix l'est).
 */
export function zrWebhookUrl(integrationId: string): string | null {
  const base = publicWebhookBaseUrl()
  return base ? `${base}/api/webhooks/zr/${encodeURIComponent(integrationId)}` : null
}

/** Poids par défaut d'un colis, en kg : nombre strictement positif, sinon 1. */
export function defaultParcelWeightKg(): number {
  const raw = process.env.ZR_DEFAULT_PARCEL_WEIGHT_KG?.trim()
  const n   = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n > 0 && n <= 1000 ? n : DEFAULT_WEIGHT_KG
}

/**
 * Dimensions par défaut d'un colis, en cm : « longueur x largeur x hauteur »
 * (`30x20x10`), trois nombres strictement positifs, 1000 au plus. Une seule
 * valeur invalide : 30x20x10.
 */
export function defaultParcelDimensions(): ParcelDimensions {
  const parts = (process.env.ZR_DEFAULT_PARCEL_DIMENSIONS_CM ?? '').toLowerCase().split('x').map((v) => Number(v.trim()))
  const valid = parts.length === 3 && parts.every((n) => Number.isFinite(n) && n > 0 && n <= 1000)
  if (!valid) return { ...DEFAULT_DIMENSIONS_CM }
  const [length, width, height] = parts
  return { length, width, height }
}
