// Primitives cryptographiques des plateformes partenaires.
// Aléa : node:crypto uniquement. Hachage : SHA-256 (comme les clés API).

import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto'
import { hashApiKey } from '@/lib/utils'

// fpi : invitation de l'espace partenaire ; fpp : session de l'espace partenaire.
export type TokenPrefix = 'fmc' | 'fms' | 'fmr' | 'fma' | 'fmt' | 'fpi' | 'fpp'

// client_id : 16 octets ; secrets, jetons, codes, tickets : 32 octets.
const BYTES: Record<TokenPrefix, number> = { fmc: 16, fms: 32, fmr: 32, fma: 32, fmt: 32, fpi: 32, fpp: 32 }

export function generateToken(prefix: TokenPrefix): string {
  return `${prefix}_${randomBytes(BYTES[prefix]).toString('base64url')}`
}

export function hashToken(raw: string): string {
  return hashApiKey(raw)
}

/** Comparaison en temps constant ; longueurs différentes → false. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

/** code_challenge = BASE64URL(SHA256(verifier)) (RFC 7636, méthode S256). */
export function pkceChallengeS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'utf8').digest('base64url')
}

/** code_verifier : 43 à 128 caractères parmi [A-Za-z0-9-._~]. */
export function isValidCodeVerifier(v: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(v)
}

/** Code à 6 chiffres envoyé par email. */
export function generateEmailCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0')
}
