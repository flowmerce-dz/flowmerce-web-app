// lib/dzbuild/oauth.ts — Flowmerce
//
// OAuth 2 + PKCE avec DZBuild : tentative de connexion (cookie), URL
// d'autorisation, échange du code. Serveur uniquement.
//
// Aucun code, token, secret ni corps de réponse n'est journalisé ou placé dans
// une erreur.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { decrypt, encrypt } from '@/lib/crypto/encryption'
import { DZBUILD_SCOPES, type DzbuildConfig } from './config'

const AUTHORIZE_URL = 'https://dzbuild.com/oauth/apps/authorize'
const TOKEN_URL     = 'https://dzbuild.com/oauth/apps/token'
const TIMEOUT_MS    = 10_000
// Obligatoire : DZBuild répond 403 sans User-Agent.
export const USER_AGENT = 'Flowmerce/1.0'

// ── Tentative de connexion ───────────────────────────────────────────────────

export const OAUTH_COOKIE     = 'fm_dzbuild_oauth'
export const OAUTH_TTL_SECONDS = 10 * 60
export const OAUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure:   true,
  sameSite: 'lax',
  path:     '/api/integrations/dzbuild',
} as const

const COOKIE_CONTEXT = 'dzbuild-oauth'

const AttemptSchema = z.object({
  vendorId:  z.string().min(1),
  state:     z.string().min(1),
  verifier:  z.string().min(1),
  expiresAt: z.number(),
})
export type OAuthAttempt = z.infer<typeof AttemptSchema>

export function createAttempt(vendorId: string): OAuthAttempt {
  return {
    vendorId,
    state:     randomBytes(32).toString('base64url'),
    verifier:  randomBytes(32).toString('base64url'),
    expiresAt: Date.now() + OAUTH_TTL_SECONDS * 1000,
  }
}

export const sealAttempt = (attempt: OAuthAttempt): string => encrypt(JSON.stringify(attempt), COOKIE_CONTEXT)

/** Null si le cookie est absent, altéré ou expiré (l'expiration ne dépend pas du navigateur). */
export function openAttempt(cookie: string | undefined): OAuthAttempt | null {
  if (!cookie) return null
  try {
    const attempt = AttemptSchema.parse(JSON.parse(decrypt(cookie, COOKIE_CONTEXT)))
    return attempt.expiresAt > Date.now() ? attempt : null
  } catch {
    return null
  }
}

const sha256 = (value: string) => createHash('sha256').update(value)

export function sameState(expected: string, received: string | null): boolean {
  return received !== null && timingSafeEqual(sha256(expected).digest(), sha256(received).digest())
}

// ── Autorisation ─────────────────────────────────────────────────────────────

export function authorizeUrl(config: DzbuildConfig, attempt: OAuthAttempt): string {
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    response_type:         'code',
    client_id:             config.clientId,
    redirect_uri:          config.redirectUri,
    scope:                 DZBUILD_SCOPES.join(' '),
    state:                 attempt.state,
    code_challenge:        sha256(attempt.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString().replaceAll('+', '%20') // séparateur de scopes attendu par DZBuild
  return url.toString()
}

// ── Échange du code ──────────────────────────────────────────────────────────

const id = z.union([z.string().trim().min(1), z.number().int()]).transform(String)

const TokenResponseSchema = z.object({
  scope: z.string().nullish(),
  stores: z.array(z.object({
    store_id:     id,
    store_name:   z.string().nullish(),
    install_id:   id,
    access_token: z.string().min(1),
  })),
})

export interface DzbuildStore {
  storeId:     string
  storeName:   string | null
  installId:   string
  accessToken: string
}

export type ExchangeResult =
  | { ok: true; stores: DzbuildStore[]; scopes: string[] }
  | { ok: false; reason: 'expired_code' | 'rejected' | 'unreachable' | 'unexpected'; status?: number }

/**
 * Échange le code contre un token par boutique. Un seul appel, jamais de
 * nouvel essai : le code est à usage unique. Ne lève jamais.
 */
export async function exchangeCode(config: DzbuildConfig, code: string, verifier: string): Promise<ExchangeResult> {
  let res: Response
  try {
    res = await fetch(TOKEN_URL, {
      method:  'POST',
      headers: {
        'Accept':       'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent':   USER_AGENT,
      },
      body: new URLSearchParams({
        grant_type:    'authorization_code',
        code,
        redirect_uri:  config.redirectUri,
        code_verifier: verifier,
        client_id:     config.clientId,
        client_secret: config.clientSecret,
      }).toString(),
      signal:   AbortSignal.timeout(TIMEOUT_MS),
      cache:    'no-store',
      redirect: 'error',
    })
  } catch {
    return { ok: false, reason: 'unreachable' }
  }

  const { status } = res
  const json: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    if (status >= 500) return { ok: false, reason: 'unreachable', status }
    const expired = (json as { error?: unknown } | null)?.error === 'invalid_grant'
    return { ok: false, reason: expired ? 'expired_code' : 'rejected', status }
  }

  const parsed = TokenResponseSchema.safeParse(json)
  if (!parsed.success) return { ok: false, reason: 'unexpected', status }
  return {
    ok: true,
    // Scopes réellement accordés ; absents, ce sont ceux demandés (RFC 6749, 5.1).
    scopes: parsed.data.scope?.split(/\s+/).filter(Boolean) ?? [...DZBUILD_SCOPES],
    stores: parsed.data.stores.map((s) => ({
      storeId:     s.store_id,
      storeName:   s.store_name?.trim() || null,
      installId:   s.install_id,
      accessToken: s.access_token,
    })),
  }
}
