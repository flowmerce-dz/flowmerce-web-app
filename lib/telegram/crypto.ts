// lib/telegram/crypto.ts — Flowmerce
//
// Primitives des jetons Telegram. Aléa : node:crypto uniquement. Hachage :
// SHA-256, comme les clés API (lib/utils.ts).

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { hashApiKey } from '@/lib/utils'

/**
 * Jeton du lien Telegram « Démarrer » : préfixe fmg_ + 32 octets aléatoires
 * en base64url, soit 47 caractères, sous la limite de 64 de Telegram.
 */
export function generateLinkToken(): string {
  return `fmg_${randomBytes(32).toString('base64url')}`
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
