// lib/delivery/zr-express/client.ts — Flowmerce
//
// Client HTTP de l'API ZR Express. STRICTEMENT SERVEUR : il manipule la
// secretKey du marchand.
//
// `zrRequest` porte la base URL, la version d'API, les en-têtes
// d'authentification, le délai de 10 s et la traduction des erreurs. Au-dessus :
// `verifyCredentials` (connexion du marchand), `findParcelByExternalId` et
// `getParcel` (vérification d'une réclamation).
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
  /** Erreur réseau ou 5xx. */
  | 'unreachable'
  /** Délai dépassé (celui de la requête ou celui de l'appelant). */
  | 'timeout'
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
  /** Délai global de l'appelant, en plus du délai de 10 s propre à la requête. */
  signal?: AbortSignal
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
  // Entrée `unknown` : un schéma peut normaliser (ex. `undefined` → `null`).
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  options: ZrRequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'Accept':    'application/json',
    'X-Api-Key': auth.secretKey,
  }
  if (auth.tenantId) headers['X-Tenant'] = auth.tenantId
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const signal  = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout

  let res: Response
  try {
    res = await fetch(`${BASE_URL}/api/v${API_VERSION}${path}`, {
      method:   options.method ?? 'GET',
      headers,
      body:     options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal,
      cache:    'no-store',
      redirect: 'error',
    })
  } catch {
    // TypeError réseau, AbortError / TimeoutError : détail volontairement perdu.
    // Le signal dit lequel des deux : un délai écoulé l'a interrompu.
    throw new ZrExpressError(signal.aborted ? 'timeout' : 'unreachable')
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
    throw new ZrExpressError(signal.aborted ? 'timeout' : 'unexpected', res.status)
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
      case 'timeout':
      case 'unreachable':  return { ok: false, reason: 'unreachable' }
      default:             return { ok: false, reason: 'unexpected' }
    }
  }
}

// ── Colis ────────────────────────────────────────────────────────────────────
//
// Seuls les champs utiles à la vérification d'une réclamation sont lus : zod
// écarte le reste de la réponse (adresse, montants, historique…), qui n'est
// donc jamais conservé ni journalisé par erreur.

const nullableString = z.string().nullish().transform((v) => v ?? null)

const ParcelSummarySchema = z.object({
  id:               z.string().min(1),
  trackingNumber:   nullableString,
  externalId:       nullableString,
  type:             nullableString,
  isReturn:         z.boolean().nullish().transform((v) => v ?? null),
  deliveredAt:      nullableString,
  returnedAt:       nullableString,
  markedAsReturnAt: nullableString,
  state:            z.object({ name: nullableString }).nullish().transform((v) => v ?? null),
  customer: z
    .object({
      phone: z
        .object({ number1: nullableString, number2: nullableString, number3: nullableString })
        .nullish()
        .transform((v) => v ?? null),
    })
    .nullish()
    .transform((v) => v ?? null),
})

const OrderedProductSchema = z.object({
  productId:   nullableString,
  productName: nullableString,
  productSku:  nullableString,
  quantity:    z.number().nullish().transform((v) => v ?? null),
})

const ParcelSchema = ParcelSummarySchema.extend({
  orderedProducts: z.array(OrderedProductSchema).nullish().transform((v) => v ?? []),
})

const ParcelSearchSchema = z.object({
  items:      z.array(ParcelSummarySchema),
  totalCount: z.number().int().nonnegative(),
})

export type ZrParcelSummary  = z.infer<typeof ParcelSummarySchema>
export type ZrOrderedProduct = z.infer<typeof OrderedProductSchema>
export type ZrParcel         = z.infer<typeof ParcelSchema>

export type FindParcelResult =
  | { status: 'found'; parcel: ZrParcelSummary }
  | { status: 'not_found' }
  /** Plusieurs envois normaux pour ce n° de commande : impossible de choisir. */
  | { status: 'ambiguous'; count: number }

const SEARCH_PAGE_SIZE = 10

/** Envoi normal vers le client, par opposition à un colis retour ou d'échange. */
const isOutboundParcel = (p: ZrParcelSummary) => p.type === 'standard' && p.isReturn === false

/**
 * Cherche l'envoi normal d'une commande : POST /parcels/search sur `externalId`.
 * Les colis retour et les autres types sont ignorés. Lève un `ZrExpressError`.
 */
export async function findParcelByExternalId(
  auth:       Required<ZrAuth>,
  externalId: string,
  options:    { signal?: AbortSignal } = {},
): Promise<FindParcelResult> {
  const res = await zrRequest('/parcels/search', auth, ParcelSearchSchema, {
    method: 'POST',
    body: {
      advancedFilter: { field: 'externalId', operator: 'eq', value: externalId },
      pageSize:       SEARCH_PAGE_SIZE,
      pageNumber:     1,
    },
    signal: options.signal,
  })

  // Le filtre `eq` est appliqué par ZR ; il est revérifié ici, sans tolérance.
  const outbound = res.items.filter((p) => p.externalId === externalId && isOutboundParcel(p))

  // Plus d'une page de résultats : des colis non lus pourraient être d'autres
  // envois de la même commande. Aucun n'est retenu.
  if (outbound.length > 1 || res.totalCount > res.items.length) {
    return { status: 'ambiguous', count: Math.max(outbound.length, res.totalCount) }
  }
  if (outbound.length === 0) return { status: 'not_found' }
  return { status: 'found', parcel: outbound[0] }
}

/** Détail d'un colis, produits commandés compris : GET /parcels/{id}. Lève un `ZrExpressError`. */
export async function getParcel(
  auth:     Required<ZrAuth>,
  parcelId: string,
  options:  { signal?: AbortSignal } = {},
): Promise<ZrParcel> {
  return zrRequest(`/parcels/${encodeURIComponent(parcelId)}`, auth, ParcelSchema, {
    signal: options.signal,
  })
}
