// lib/delivery/zr-express/client.ts — Flowmerce
//
// Client HTTP de l'API ZR Express. STRICTEMENT SERVEUR : il manipule la
// secretKey du marchand.
//
// Infrastructure commune aux futures fonctionnalités (colis, échanges,
// remboursements) : `zrRequest` porte la base URL, la version d'API, les
// en-têtes d'authentification, le délai de 10 s et la traduction des erreurs.
// Seule `verifyCredentials` est exposée pour l'instant.
//
// Authentification ZR :
//   · X-Api-Key : <secretKey>   — toujours (pas de Bearer) ;
//   · X-Tenant  : <tenantId>    — sur les endpoints métier, pas sur /users/profile.
// Limite : 300 requêtes / 60 s (en-têtes ratelimit-*), 429 au-delà.
//
// Sécurité : la secretKey ne figure ni dans l'URL, ni dans un journal, ni dans
// un message d'erreur. Une erreur réseau de fetch n'est jamais relayée telle
// quelle : seul un code court (`ZrErrorCode`) et le statut HTTP sortent d'ici.

import { z } from 'zod'

const BASE_URL    = 'https://api.zrexpress.app'
const API_VERSION = 1
const TIMEOUT_MS  = 10_000

export type ZrErrorCode =
  /** 401 / 403 : clé invalide, expirée ou révoquée. */
  | 'unauthorized'
  /** 429 : limite de 300 requêtes / 60 s atteinte. */
  | 'rate_limited'
  /** Erreur réseau, délai dépassé ou 5xx. */
  | 'unreachable'
  /** Autre statut, ou réponse qui n'a pas la forme attendue. */
  | 'unexpected'

export class ZrExpressError extends Error {
  constructor(
    readonly code: ZrErrorCode,
    readonly status?: number,
  ) {
    super(`ZR Express : ${code}${status ? ` (HTTP ${status})` : ''}`)
    this.name = 'ZrExpressError'
  }
}

export interface ZrAuth {
  secretKey: string
  /** Requis par les endpoints métier ; omis pour /users/profile. */
  tenantId?: string
}

interface ZrRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?:   unknown
}

function mapStatus(status: number): ZrErrorCode {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/**
 * Appel brut à l'API ZR. `path` commence après `/api/v{version}`, ex. `/users/profile`.
 * Lève toujours un `ZrExpressError`, jamais l'erreur d'origine.
 */
export async function zrRequest<T>(
  path: string,
  auth: ZrAuth,
  schema: z.ZodType<T>,
  options: ZrRequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'Accept':    'application/json',
    'X-Api-Key': auth.secretKey,
  }
  if (auth.tenantId) headers['X-Tenant'] = auth.tenantId
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  let res: Response
  try {
    res = await fetch(`${BASE_URL}/api/v${API_VERSION}${path}`, {
      method:   options.method ?? 'GET',
      headers,
      body:     options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal:   AbortSignal.timeout(TIMEOUT_MS),
      cache:    'no-store',
      redirect: 'error',
    })
  } catch {
    // TypeError réseau, AbortError / TimeoutError : détail volontairement perdu.
    throw new ZrExpressError('unreachable')
  }

  if (!res.ok) {
    // Corps non lu : il pourrait refléter les en-têtes envoyés.
    await res.body?.cancel().catch(() => {})
    throw new ZrExpressError(mapStatus(res.status), res.status)
  }

  let json: unknown
  try {
    json = await res.json()
  } catch {
    throw new ZrExpressError('unexpected', res.status)
  }

  const parsed = schema.safeParse(json)
  if (!parsed.success) throw new ZrExpressError('unexpected', res.status)
  return parsed.data
}

// ── Vérification des identifiants ────────────────────────────────────────────

const ProfileSchema = z.object({
  memberships: z.array(
    z.object({
      tenantId:   z.string(),
      tenantName: z.string().nullish(),
      isActive:   z.boolean(),
    }),
  ),
})

export type VerifyCredentialsResult =
  | { ok: true; accountName: string | null }
  | { ok: false; reason: 'invalid_key' | 'tenant_mismatch' | 'rate_limited' | 'unreachable' | 'unexpected' }

const normalizeId = (v: string) => v.trim().toLowerCase()

/**
 * Vérifie une paire (secretKey, tenantId) avec GET /api/v1/users/profile :
 * la clé doit être acceptée ET le tenant doit figurer, actif, parmi les
 * appartenances du profil. Ne lève jamais.
 */
export async function verifyCredentials(secretKey: string, tenantId: string): Promise<VerifyCredentialsResult> {
  try {
    const profile = await zrRequest('/users/profile', { secretKey }, ProfileSchema)
    const wanted  = normalizeId(tenantId)
    const match   = profile.memberships.find((m) => m.isActive && normalizeId(m.tenantId) === wanted)
    if (!match) return { ok: false, reason: 'tenant_mismatch' }
    return { ok: true, accountName: match.tenantName?.trim() || null }
  } catch (err) {
    if (!(err instanceof ZrExpressError)) return { ok: false, reason: 'unexpected' }
    switch (err.code) {
      case 'unauthorized': return { ok: false, reason: 'invalid_key' }
      case 'rate_limited': return { ok: false, reason: 'rate_limited' }
      case 'unreachable':  return { ok: false, reason: 'unreachable' }
      default:             return { ok: false, reason: 'unexpected' }
    }
  }
}
