// lib/delivery/svix.ts — Flowmerce
//
// Vérification d'une signature de webhook au format Svix, sans dépendance :
//
//   contenu signé : `${svix-id}.${svix-timestamp}.${corps brut}`
//   clé           : secret `whsec_<base64>`, décodé
//   signature     : base64(HMAC-SHA256(clé, contenu signé))
//   en-tête       : `svix-signature` = liste séparée par des espaces de
//                   `v1,<signature>` (plusieurs pendant une rotation de secret)
//   horodatage    : secondes Unix, tolérance de 5 minutes dans les deux sens
//
// Comparaison en temps constant. Le corps doit être l'octet près celui reçu :
// jamais un JSON re-sérialisé.

import { createHmac, timingSafeEqual } from 'node:crypto'

export const SVIX_TOLERANCE_SECONDS = 5 * 60

export type SvixVerifyResult =
  | { ok: true }
  | { ok: false; reason: 'missing_headers' | 'bad_secret' | 'bad_timestamp' | 'expired' | 'bad_signature' }

export interface SvixHeaders {
  id:        string | null
  timestamp: string | null
  signature: string | null
}

function secretKey(secret: string): Buffer | null {
  const raw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : null
  if (!raw) return null
  const key = Buffer.from(raw, 'base64')
  return key.length > 0 ? key : null
}

/** Signature `v1` attendue (base64), pour les tests et le faux transporteur. */
export function signSvix(secret: string, id: string, timestamp: string | number, body: string): string {
  const key = secretKey(secret)
  if (!key) throw new Error('Secret Svix invalide')
  return createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')
}

export function verifySvixSignature(
  secret:  string,
  headers: SvixHeaders,
  body:    string,
  now:     Date = new Date(),
): SvixVerifyResult {
  const { id, timestamp, signature } = headers
  if (!id || !timestamp || !signature) return { ok: false, reason: 'missing_headers' }

  const key = secretKey(secret)
  if (!key) return { ok: false, reason: 'bad_secret' }

  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' }
  const ts = Number(timestamp)
  if (Math.abs(Math.floor(now.getTime() / 1000) - ts) > SVIX_TOLERANCE_SECONDS) {
    return { ok: false, reason: 'expired' }
  }

  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()
  for (const part of signature.split(' ')) {
    const [version, value] = part.split(',', 2)
    if (version !== 'v1' || !value) continue
    let given: Buffer
    try {
      given = Buffer.from(value, 'base64')
    } catch {
      continue
    }
    if (given.length === expected.length && timingSafeEqual(given, expected)) return { ok: true }
  }
  return { ok: false, reason: 'bad_signature' }
}
