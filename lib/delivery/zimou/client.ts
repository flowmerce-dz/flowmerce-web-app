// lib/delivery/zimou/client.ts — Flowmerce
//
// Client HTTP de l'API Zimou Express v3 (docs/livraison/zimou-api.md, doc
// officielle lue le 12/12/2026). STRICTEMENT SERVEUR : il manipule le token
// API du marchand.
//
// Base : https://zimou.express/api/v3/. Authentification : en-tête
// `Authorization: Bearer <token>` ; `Accept: application/json`,
// `Accept-Language: fr`, corps JSON.
//
// Quotas (doc §1) : 60 requêtes/minute par compte (tous ses tokens
// confondus). Dépassement : 429 `{"message": "Too Many Attempts."}` avec
// `Retry-After`. Sur 429, `Retry-After` (secondes) est respecté pour UNE seule
// nouvelle tentative ; une attente de plus de 10 s n'est pas tentée (erreur
// `rate_limited`). Le rythme du suivi quotidien (lib/delivery/parcel-polling,
// 50/min par compte) reste sous ce quota.
//
// Pagination (doc §1) : `data` + `links` + `meta`, paramètre `page`. La page
// suivante est demandée par Flowmerce lui-même (même chemin, `page` + 1) :
// aucun lien renvoyé par l'API n'est suivi, le token ne part jamais ailleurs.
//
// Données client : NON masquées par Zimou (doc §3). Elles ne sont lues que
// pour être recopiées dans un colis d'échange ou de renvoi, ou comparées
// (téléphone) ; jamais journalisées.
//
// Sécurité : le token ne figure ni dans l'URL, ni dans un journal, ni dans un
// message d'erreur.

import { z } from 'zod'
import { DeliveryProviderError, type DeliveryErrorCode } from '@/lib/delivery/errors'

export const ZIMOU_BASE_URL = 'https://zimou.express/api/v3/'
const TIMEOUT_MS = 10_000
/** Attente maximale acceptée sur un 429 avant l'unique nouvelle tentative. */
export const ZIMOU_MAX_RETRY_AFTER_MS = 10_000
/** Attente sur un 429 sans en-tête `Retry-After`. */
const DEFAULT_RETRY_AFTER_MS = 1_000
/** Garde-fou de pagination. */
const MAX_PAGES = 5

export class ZimouError extends DeliveryProviderError {
  /** `refused` : `error` non nul dans une réponse lisible, rien n'a été créé. */
  constructor(code: DeliveryErrorCode, status?: number, detail?: string, refused = false) {
    super(code, `Zimou Express : ${code}${status ? ` (HTTP ${status})` : ''}`, status, detail, refused)
    this.name = 'ZimouError'
  }
}

export interface ZimouAuth {
  apiToken: string
}

// ── Requête ──────────────────────────────────────────────────────────────────

/** Paramètres de requête, dans l'ordre ; une clé peut se répéter (`packages[]`). */
export type ZimouQuery = ReadonlyArray<readonly [string, string]>

interface RequestOptions {
  method?: 'GET' | 'POST'
  body?:   unknown
  query?:  ZimouQuery
  signal?: AbortSignal
  /** Lit le motif d'un refus 4xx (affichable au marchand, jamais journalisé). */
  readErrorDetail?: boolean
}

const DETAIL_MAX = 400

function mapStatus(status: number): DeliveryErrorCode {
  // 403 `{"message": ""}` : rôle ou permission insuffisant (doc §1).
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/**
 * Motif lisible d'un refus Zimou, sans le token, tronqué. Une 422 renvoie
 * `{"message": "...", "errors": {"<champ>": ["..."]}}` (doc §1).
 */
export function zimouRefusalDetail(raw: unknown, apiToken: string): string | undefined {
  const parts: string[] = []
  const collect = (v: unknown, depth = 0) => {
    if (depth > 3 || v === null || v === undefined) return
    if (typeof v === 'string') { if (v.trim()) parts.push(v.trim()); return }
    if (Array.isArray(v)) { v.forEach((x) => collect(x, depth + 1)); return }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      collect(o.message, depth + 1)
      // `errors` : messages par champ, seules les valeurs sont lues.
      if (o.errors && typeof o.errors === 'object') Object.values(o.errors).forEach((x) => collect(x, depth + 1))
    }
  }
  collect(raw)
  let detail = [...new Set(parts)].join(' · ').replace(/\s+/g, ' ').trim()
  if (apiToken) detail = detail.split(apiToken).join('••••')
  if (!detail) return undefined
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail
}

async function readRefusal(res: Response, apiToken: string): Promise<string | undefined> {
  try {
    const text = (await res.text()).slice(0, 8_000)
    try {
      return zimouRefusalDetail(JSON.parse(text), apiToken)
    } catch {
      return zimouRefusalDetail(text, apiToken)
    }
  } catch {
    return undefined
  }
}

/** `Retry-After` en millisecondes : secondes ou date HTTP ; null si illisible. */
export function zimouRetryAfterMs(header: string | null, now: number = Date.now()): number | null {
  if (header === null) return DEFAULT_RETRY_AFTER_MS
  const v = header.trim()
  if (/^\d+$/.test(v)) return Number(v) * 1000
  const at = Date.parse(v)
  return Number.isNaN(at) ? null : Math.max(0, at - now)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'))
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); reject(new Error('aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** URL d'un chemin relatif à /api/v3/ ; null s'il sort de l'API. */
export function resolveZimouUrl(path: string): URL | null {
  let url: URL
  try {
    url = new URL(path.replace(/^\/+/, ''), ZIMOU_BASE_URL)
  } catch {
    return null
  }
  const base = new URL(ZIMOU_BASE_URL)
  return url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url : null
}

/**
 * Appel à l'API Zimou. `path` : chemin relatif à /api/v3/ (`packages`).
 * Lève toujours un `ZimouError`.
 */
export async function zimouRequest<T>(
  path:    string,
  auth:    ZimouAuth,
  schema:  z.ZodType<T, z.ZodTypeDef, unknown>,
  options: RequestOptions = {},
): Promise<T> {
  const url = resolveZimouUrl(path)
  if (!url) throw new ZimouError('unexpected')
  for (const [k, v] of options.query ?? []) url.searchParams.append(k, v)

  const headers: Record<string, string> = {
    'Accept':          'application/json',
    'Accept-Language': 'fr',
    'Authorization':   `Bearer ${auth.apiToken}`,
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  let res: Response | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const signal  = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    try {
      res = await fetch(url, {
        method:   options.method ?? 'GET',
        headers,
        body:     options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal,
        cache:    'no-store',
        redirect: 'error',
      })
    } catch {
      throw new ZimouError(signal.aborted ? 'timeout' : 'unreachable')
    }

    if (res.status !== 429 || attempt === 1) break

    // Quota dépassé : une seule nouvelle tentative, après l'attente demandée.
    const wait = zimouRetryAfterMs(res.headers.get('retry-after'))
    await res.body?.cancel().catch(() => {})
    if (wait === null || wait > ZIMOU_MAX_RETRY_AFTER_MS) throw new ZimouError('rate_limited', 429)
    try {
      await sleep(wait, options.signal)
    } catch {
      throw new ZimouError('timeout')
    }
  }
  res = res!

  if (!res.ok) {
    if (options.readErrorDetail && res.status >= 400 && res.status < 500 && mapStatus(res.status) === 'unexpected') {
      throw new ZimouError('unexpected', res.status, await readRefusal(res, auth.apiToken))
    }
    await res.body?.cancel().catch(() => {})
    throw new ZimouError(mapStatus(res.status), res.status)
  }

  let json: unknown
  try {
    const text = await res.text()
    json = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    throw new ZimouError('unexpected', res.status)
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw new ZimouError('unexpected', res.status)
  return parsed.data
}

// ── Pagination ───────────────────────────────────────────────────────────────

const looseNumber = z.unknown().transform((v): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
})

const nullableString = z.unknown().transform((v): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : typeof v === 'number' ? String(v) : null)

/** Booléen tel que l'API l'envoie (true/false, 0/1, "0"/"1") ; sinon null. */
const looseBoolean = z.unknown().transform((v): boolean | null => {
  if (typeof v === 'boolean') return v
  if (v === 1 || v === '1' || v === 'true') return true
  if (v === 0 || v === '0' || v === 'false') return false
  return null
})

const PageMetaSchema = z.object({
  links: z.object({ next: z.unknown() }).passthrough().nullish(),
  meta:  z.object({ current_page: looseNumber, last_page: looseNumber }).passthrough().nullish(),
})

export interface Page<T> {
  items:   T[]
  hasMore: boolean
}

/**
 * Page `page` d'une liste : `{ data, links, meta }` (doc §1). Une liste
 * nue (tableau) est aussi acceptée, sans page suivante. Il reste des pages si
 * `links.next` est renseigné ou si `meta.current_page < meta.last_page`.
 */
async function zimouPage<T>(
  path:    string,
  auth:    ZimouAuth,
  item:    z.ZodType<T, z.ZodTypeDef, unknown>,
  page:    number,
  options: { query?: ZimouQuery; signal?: AbortSignal },
): Promise<Page<T>> {
  const schema = z.union([
    z.array(item).transform((items) => ({ items, hasMore: false })),
    PageMetaSchema.extend({ data: z.array(item) }).transform((r) => ({
      items:   r.data as T[],
      hasMore: (typeof r.links?.next === 'string' && r.links.next.trim() !== '')
        || (r.meta?.current_page != null && r.meta?.last_page != null && r.meta.current_page < r.meta.last_page),
    })),
  ])
  const query: ZimouQuery = [...(options.query ?? []), ['page', String(page)]]
  return zimouRequest(path, auth, schema, { query, signal: options.signal })
}

/** Liste paginée, `maxPages` pages au plus ; `hasMore` dit s'il en restait. Lève. */
export async function zimouList<T>(
  path:    string,
  auth:    ZimouAuth,
  item:    z.ZodType<T, z.ZodTypeDef, unknown>,
  options: { query?: ZimouQuery; signal?: AbortSignal; maxPages?: number } = {},
): Promise<Page<T>> {
  const maxPages = Math.min(options.maxPages ?? MAX_PAGES, MAX_PAGES)
  const items: T[] = []
  let hasMore = true
  for (let page = 1; hasMore && page <= maxPages; page++) {
    const res = await zimouPage(path, auth, item, page, options)
    items.push(...res.items)
    hasMore = res.hasMore
  }
  return { items, hasMore }
}

// ── Vérification des identifiants ────────────────────────────────────────────

export type VerifyCredentialsResult =
  | { ok: true; accountName: null }
  | { ok: false; reason: 'invalid_key' | 'rate_limited' | 'unreachable' | 'unexpected' }

/**
 * GET /v3/user : 200 = token accepté, 401/403 = refusé. Les champs de la
 * réponse ne sont pas documentés : aucun n'est lu (pas de nom de compte).
 * Ne lève jamais.
 */
export async function verifyZimouCredentials(auth: ZimouAuth): Promise<VerifyCredentialsResult> {
  try {
    await zimouRequest('user', auth, z.unknown())
    return { ok: true, accountName: null }
  } catch (err) {
    if (!(err instanceof ZimouError)) return { ok: false, reason: 'unexpected' }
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

/** Identifiant interne d'un colis (`id`), en texte. */
const packageId = z.union([z.number().int(), z.string().trim().min(1)]).transform((v) => String(v))

/**
 * Référence (wilaya, commune, type de livraison) : la forme renvoyée par
 * l'API n'est pas documentée. Nom (texte), ID (nombre ou texte numérique) ou
 * objet `{ id, name }` sont lus.
 */
const ref = z.unknown().transform((v): { id: number | null; name: string | null } => {
  if (typeof v === 'number') return { id: Number.isFinite(v) ? v : null, name: null }
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t) return { id: null, name: null }
    return /^\d+$/.test(t) ? { id: Number(t), name: null } : { id: null, name: t }
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const id   = looseNumber.parse(o.id)
    const name = nullableString.parse(o.name)
    return { id, name }
  }
  return { id: null, name: null }
})

export type ZimouRef = z.infer<typeof ref>

const HistorySchema = z.object({
  status_id:   looseNumber,
  status_name: nullableString,
  /** `Y-m-d H:i:s`, sans fuseau (doc §5). */
  created_at:  nullableString,
}).passthrough()

export type ZimouHistoryEntry = z.infer<typeof HistorySchema>

/** `histories[]` inclus dans un colis : entrées illisibles écartées ; absent : null. */
const embeddedHistories = z.unknown().transform((v): ZimouHistoryEntry[] | null => {
  if (!Array.isArray(v)) return null
  return v.flatMap((e) => {
    const parsed = HistorySchema.safeParse(e)
    return parsed.success ? [parsed.data] : []
  })
})

// Champs documentés (doc §3) seulement. `status_name` : liste et détail ;
// `status` : GET /v3/packages/status.
const PackageSchema = z.object({
  id:                packageId,
  tracking_code:     nullableString,
  order_id:          nullableString,
  type:              nullableString,
  name:              nullableString,
  client_first_name: nullableString,
  client_last_name:  nullableString,
  client_phone:      nullableString,
  client_phone2:     nullableString,
  address:           nullableString,
  price:             looseNumber,
  free_delivery:     looseBoolean,
  can_be_opened:     looseBoolean,
  delivery_type:     ref,
  delivery_type_id:  looseNumber,
  wilaya:            ref,
  wilaya_id:         looseNumber,
  commune:           ref,
  commune_id:        looseNumber,
  /** `null` pour un envoi à domicile (doc §3). */
  office_id:         looseNumber,
  weight:            looseNumber,
  status_id:         looseNumber,
  status_name:       nullableString,
  status:            nullableString,
  histories:         embeddedHistories,
}).passthrough()

export type ZimouPackage = z.infer<typeof PackageSchema>

/** Nom du statut d'un colis : `status_name`, à défaut `status`. */
export const packageStatusName = (p: Pick<ZimouPackage, 'status_name' | 'status'>): string | null =>
  p.status_name ?? p.status

/** Objet seul, ou enveloppé dans `data` (forme du détail non documentée). */
function single<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
  return z.unknown().transform((v, ctx): T => {
    const candidate = v && typeof v === 'object' && !Array.isArray(v) && 'data' in v
      ? (v as { data: unknown }).data
      : v
    const parsed = schema.safeParse(candidate)
    if (!parsed.success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'package' })
      return z.NEVER
    }
    return parsed.data
  })
}

/**
 * GET /v3/packages?filter[query]= : recherche générique (« Generic search
 * across multiple fields. », champs couverts non documentés). L'appelant
 * garde lui-même les seuls colis pertinents. Lève un `ZimouError`.
 */
export async function searchPackages(
  auth:    ZimouAuth,
  query:   string,
  options: { signal?: AbortSignal; maxPages?: number } = {},
): Promise<Page<ZimouPackage>> {
  return zimouList('packages', auth, PackageSchema, {
    query: [['filter[query]', query]], signal: options.signal, maxPages: options.maxPages,
  })
}

/**
 * GET /v3/packages?filter[tracking_code]= : colis portant ce n° de suivi
 * (filtre documenté, doc §4). Vérifié sur l'API réelle (déc. 2026) : filtre
 * accepté, n° inconnu → liste vide ; correspondance exacte ou partielle et
 * casse NON vérifiées (compte de test sans colis) : l'appelant revérifie.
 * Lève un `ZimouError`.
 */
export async function searchPackagesByTrackingCode(
  auth:     ZimouAuth,
  tracking: string,
  options:  { signal?: AbortSignal; maxPages?: number } = {},
): Promise<Page<ZimouPackage>> {
  return zimouList('packages', auth, PackageSchema, {
    query: [['filter[tracking_code]', tracking]], signal: options.signal, maxPages: options.maxPages,
  })
}

/** GET /v3/packages/{id} : détail par identifiant interne. Lève un `ZimouError`. */
export async function getPackage(
  auth:    ZimouAuth,
  id:      string,
  options: { signal?: AbortSignal } = {},
): Promise<ZimouPackage> {
  return zimouRequest(`packages/${encodeURIComponent(id)}`, auth, single(PackageSchema), { signal: options.signal })
}

/** GET /v3/packages/{id}/histories : historique des statuts. Lève un `ZimouError`. */
export async function getPackageHistories(
  auth:    ZimouAuth,
  id:      string,
  options: { signal?: AbortSignal } = {},
): Promise<ZimouHistoryEntry[]> {
  const page = await zimouList(`packages/${encodeURIComponent(id)}/histories`, auth, HistorySchema, { signal: options.signal })
  return page.items
}

// ── Création ─────────────────────────────────────────────────────────────────

/** Colis à créer (POST /v3/packages, doc §3). Champs documentés uniquement. */
export interface ZimouPackageInput {
  type:              'ecommerce'
  name:              string
  client_first_name: string
  client_last_name:  string
  client_phone:      string
  client_phone2?:    string
  address:           string
  order_id:          string
  price:             number
  free_delivery:     boolean
  delivery_type:     string
  wilaya:            string | number
  commune:           string | number
  can_be_opened:     boolean
  /** Requis en « Point relais ». */
  office_id?:        number
  /** Échange : produit repris au client (« For exchange: product being returned. »). */
  returned_product?: string
  observation?:      string
  weight?:           number
}

export interface ZimouCreated {
  id:            string
  trackingCode:  string | null
}

const CreatedSchema = z.object({
  error:   z.unknown().optional(),
  message: z.unknown().optional(),
  data:    z.object({ id: packageId, tracking_code: nullableString }).passthrough(),
}).passthrough()

/**
 * POST /v3/packages. Réponse 201 `{ error: 0, order_id, message, data: { id,
 * tracking_code, … } }` (doc §3). `error` non nul ou refus 4xx →
 * `ZimouError` `unexpected` avec son motif. Lève un `ZimouError`.
 */
export async function createPackage(auth: ZimouAuth, input: ZimouPackageInput): Promise<ZimouCreated> {
  const res = await zimouRequest('packages', auth, z.unknown(), { method: 'POST', body: input, readErrorDetail: true })
  const parsed = CreatedSchema.safeParse(res)
  const errorFlag = parsed.success ? parsed.data.error : undefined
  if (errorFlag !== undefined && errorFlag !== null && errorFlag !== 0 && errorFlag !== '0' && errorFlag !== false) {
    throw new ZimouError('unexpected', 200, zimouRefusalDetail(res, auth.apiToken), true)
  }
  if (!parsed.success) throw new ZimouError('unexpected', 200)
  return { id: parsed.data.data.id, trackingCode: parsed.data.data.tracking_code }
}
