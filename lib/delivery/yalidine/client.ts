// lib/delivery/yalidine/client.ts — Flowmerce
//
// Client HTTP de l'API Yalidine. STRICTEMENT SERVEUR : il manipule l'API token
// du marchand.
//
// Famille Yalidine : Guepex expose exactement la même API (en-têtes, quotas,
// endpoints, champs, statuts) sous une autre URL de base. L'API visée
// (`YalidineAuth.api` : URL de base et nom affiché) est portée par les
// identifiants ; sans elle, c'est Yalidine.
//
// `yalidineRequest` porte la base URL, les en-têtes d'authentification, le
// délai de 10 s, la traduction des erreurs et la reprise sur 429.
//
// Authentification : en-têtes X-API-ID et X-API-TOKEN ; corps JSON.
// Quotas (doc §1) : 5/s, 50/min, 1000/h, 10000/j, en fenêtres fixes ouvertes
// par la première requête. Sur 429, `Retry-After` (secondes) est respecté
// pour UNE seule nouvelle tentative ; une attente trop longue n'est pas tentée.
// Des dépassements répétés suspendent l'accès : ne jamais insister.
//
// Données masquées (doc §1) : en GET et en PATCH, `firstname`, `familyname`,
// `contact_phone`, `address`, `phone_number` et le téléphone de `qr_text` sont
// masqués par Yalidine (« 0********6 »). Ils ne sont JAMAIS lus ici (zod les
// écarte) : rien ne peut les réutiliser par erreur.
//
// Sécurité : le token ne figure ni dans l'URL, ni dans un journal, ni dans un
// message d'erreur. Un lien de pagination n'est suivi que s'il reste sur
// l'API visée (même origine, même chemin /v1/) : les en-têtes
// d'authentification ne partent jamais ailleurs, pas même vers l'autre
// transporteur de la famille.

import { z } from 'zod'
import { DeliveryProviderError, UNREADABLE_BODY, withDiagnostic, type DeliveryErrorCode } from '@/lib/delivery/errors'
import { isYalidineDeletableStatus, YALIDINE_DELETABLE_STATUS } from '@/lib/delivery/yalidine/states'

export const YALIDINE_BASE_URL = 'https://api.yalidine.app/v1/'
const TIMEOUT_MS          = 10_000
/** Attente maximale acceptée sur un 429 avant l'unique nouvelle tentative. */
export const MAX_RETRY_AFTER_MS = 10_000
/** Attente sur un 429 sans en-tête `Retry-After`. */
const DEFAULT_RETRY_AFTER_MS = 1_000
/** Garde-fou de pagination. */
const MAX_PAGES = 20

export class YalidineError extends DeliveryProviderError {
  /** `refused` : refus explicite du transporteur (rien n'a été créé). */
  constructor(code: DeliveryErrorCode, status?: number, detail?: string, refused = false) {
    super(code, `Yalidine : ${code}${status ? ` (HTTP ${status})` : ''}`, status, detail, refused)
    this.name = 'YalidineError'
  }
}

/**
 * Liste des bureaux (GET /centers) illisible : même code et même diagnostic que
 * l'erreur d'origine, mais un message propre au marchand (rien n'est créé).
 */
export class YalidineDeskListError extends YalidineError {
  constructor(cause: YalidineError) {
    super(cause.code, cause.status)
    this.name = 'YalidineDeskListError'
    this.diagnostic = cause.diagnostic
  }
}

/** Transporteur de la famille Yalidine : même API, URL de base et nom propres. */
export interface YalidineFamilyApi {
  /** URL de base, terminée par « / » (ex. https://api.yalidine.app/v1/). */
  baseUrl: string
  /** Nom affiché au marchand dans les messages (« Yalidine », « Guepex »). */
  name:    string
}

export const YALIDINE_API: YalidineFamilyApi = { baseUrl: YALIDINE_BASE_URL, name: 'Yalidine' }

export interface YalidineAuth {
  apiId:    string
  apiToken: string
  /** API visée ; absente : Yalidine. */
  api?:     YalidineFamilyApi
}

/** API visée par ces identifiants (Yalidine par défaut). */
export function apiOf(auth: Pick<YalidineAuth, 'api'>): YalidineFamilyApi {
  return auth.api ?? YALIDINE_API
}

// ── Requête ──────────────────────────────────────────────────────────────────

interface RequestOptions {
  method?:  'GET' | 'POST' | 'DELETE'
  body?:    unknown
  query?:   Record<string, string>
  signal?:  AbortSignal
  /** Lit le motif d'un refus 4xx (affichable au marchand, jamais journalisé). */
  readErrorDetail?: boolean
}

const DETAIL_MAX = 400

function mapStatus(status: number): DeliveryErrorCode {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/** Motif lisible d'un message d'erreur Yalidine, sans le token, tronqué. */
export function cleanDetail(raw: unknown, apiToken: string): string | undefined {
  const parts: string[] = []
  const collect = (v: unknown, depth = 0) => {
    if (depth > 2 || v === null || v === undefined) return
    if (typeof v === 'string') { if (v.trim()) parts.push(v.trim()); return }
    if (Array.isArray(v)) { v.forEach((x) => collect(x, depth + 1)); return }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      for (const key of ['message', 'error', 'detail', 'title', 'errors']) collect(o[key], depth + 1)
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
      return cleanDetail(JSON.parse(text), apiToken)
    } catch {
      return cleanDetail(text, apiToken)
    }
  } catch {
    return undefined
  }
}

/** Corps d'une réponse en erreur, pour `withDiagnostic` seulement : JSON lu ou `UNREADABLE_BODY`. */
async function readDiagnosticBody(res: Response): Promise<unknown> {
  try {
    const text = (await res.text()).slice(0, 8_000)
    return text.trim() === '' ? null : JSON.parse(text)
  } catch {
    return UNREADABLE_BODY
  }
}

/** `Retry-After` en millisecondes : secondes ou date HTTP ; null si illisible. */
export function retryAfterMs(header: string | null, now: number = Date.now()): number | null {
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

/** URL d'un chemin relatif ou d'un lien de pagination ; null s'il sort de l'API visée. */
export function resolveYalidineUrl(pathOrUrl: string, baseUrl: string = YALIDINE_BASE_URL): URL | null {
  let url: URL
  try {
    url = new URL(pathOrUrl.replace(/^\/+/, ''), baseUrl)
  } catch {
    return null
  }
  const base = new URL(baseUrl)
  return url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url : null
}

/**
 * Appel à l'API visée (`apiOf(auth)`, Yalidine par défaut). `pathOrUrl` :
 * chemin relatif à /v1/ (`parcels`) ou lien de pagination renvoyé par l'API.
 * Lève toujours un `YalidineError`.
 */
export async function yalidineRequest<T>(
  pathOrUrl: string,
  auth:      YalidineAuth,
  schema:    z.ZodType<T, z.ZodTypeDef, unknown>,
  options:   RequestOptions = {},
): Promise<T> {
  const url = resolveYalidineUrl(pathOrUrl, apiOf(auth).baseUrl)
  if (!url) throw new YalidineError('unexpected')
  for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v)

  const headers: Record<string, string> = {
    'Accept':      'application/json',
    'X-API-ID':    auth.apiId,
    'X-API-TOKEN': auth.apiToken,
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
      throw new YalidineError(signal.aborted ? 'timeout' : 'unreachable')
    }

    if (res.status !== 429 || attempt === 1) break

    // Quota dépassé : une seule nouvelle tentative, après l'attente demandée.
    const wait = retryAfterMs(res.headers.get('retry-after'))
    await res.body?.cancel().catch(() => {})
    if (wait === null || wait > MAX_RETRY_AFTER_MS) throw new YalidineError('rate_limited', 429)
    try {
      await sleep(wait, options.signal)
    } catch {
      throw new YalidineError('timeout')
    }
  }
  res = res!

  // Diagnostic d'une réponse inattendue : journal seulement (`withDiagnostic`).
  const secrets = [auth.apiToken, auth.apiId]

  if (!res.ok) {
    if (options.readErrorDetail && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403 && res.status !== 429) {
      throw new YalidineError(mapStatus(res.status), res.status, await readRefusal(res, auth.apiToken))
    }
    const code = mapStatus(res.status)
    if (code === 'unexpected') {
      throw withDiagnostic(new YalidineError(code, res.status), await readDiagnosticBody(res), secrets)
    }
    await res.body?.cancel().catch(() => {})
    throw new YalidineError(code, res.status)
  }

  // Corps vide (204, ou DELETE sans contenu) : null, que le schéma accepte ou non.
  let json: unknown
  try {
    const text = await res.text()
    json = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    throw withDiagnostic(new YalidineError('unexpected', res.status), UNREADABLE_BODY, secrets)
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw withDiagnostic(new YalidineError('unexpected', res.status), json, secrets)
  return parsed.data
}

// ── Pagination ───────────────────────────────────────────────────────────────

const PageMetaSchema = z.object({
  has_more: z.union([z.boolean(), z.number()]).nullish().transform((v) => v === true || v === 1),
  links: z
    .object({ next: z.string().nullish(), after: z.string().nullish() })
    .passthrough()
    .nullish()
    .transform((v) => v ?? null),
})

export interface Page<T> {
  items:   T[]
  hasMore: boolean
}

/**
 * Liste paginée : `{ has_more, data, links }`. Le lien suivant est
 * `links.next` ou, à défaut, `links.after`. `maxPages` : nombre de pages lues
 * au plus ; `hasMore` dit s'il en restait.
 */
export async function yalidineList<T>(
  path:    string,
  auth:    YalidineAuth,
  item:    z.ZodType<T, z.ZodTypeDef, unknown>,
  options: { query?: Record<string, string>; signal?: AbortSignal; maxPages?: number } = {},
): Promise<Page<T>> {
  const schema = PageMetaSchema.extend({ data: z.array(item) })
  const items: T[] = []
  let next: string | null = path
  let query: Record<string, string> | undefined = options.query
  let hasMore = false
  const maxPages = Math.min(options.maxPages ?? MAX_PAGES, MAX_PAGES)

  for (let page = 0; next && page < maxPages; page++) {
    const res: z.infer<typeof schema> = await yalidineRequest(next, auth, schema, { query, signal: options.signal })
    items.push(...(res.data as T[]))
    hasMore = res.has_more
    next    = hasMore ? res.links?.next ?? res.links?.after ?? null : null
    query   = undefined // le lien suivant porte déjà ses paramètres
    if (hasMore && !next) throw new YalidineError('unexpected')
  }
  return { items, hasMore }
}

// ── Vérification des identifiants ────────────────────────────────────────────

export type VerifyCredentialsResult =
  | { ok: true; accountName: null }
  | { ok: false; reason: 'invalid_key' | 'rate_limited' | 'unreachable' | 'unexpected' }

/** GET /wilayas : 200 = identifiants acceptés, 401/403 = refusés. Ne lève jamais. */
export async function verifyYalidineCredentials(auth: YalidineAuth): Promise<VerifyCredentialsResult> {
  try {
    await yalidineRequest('wilayas', auth, z.unknown())
    return { ok: true, accountName: null }
  } catch (err) {
    if (!(err instanceof YalidineError)) return { ok: false, reason: 'unexpected' }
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

const nullableString = z.unknown().transform((v): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : typeof v === 'number' ? String(v) : null)

/** Nombre tel que Yalidine l'envoie (nombre ou chaîne numérique) ; sinon null. */
const looseNumber = z.unknown().transform((v): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
})

/** Booléen tel que Yalidine l'envoie (true/false, 0/1, "0"/"1") ; sinon null. */
const looseBoolean = z.unknown().transform((v): boolean | null => {
  if (typeof v === 'boolean') return v
  if (v === 1 || v === '1' || v === 'true') return true
  if (v === 0 || v === '0' || v === 'false') return false
  return null
})

// Seuls les champs non masqués et utiles sont lus. `firstname`, `familyname`,
// `contact_phone` et `address` sont volontairement absents.
const ParcelSchema = z.object({
  tracking:           z.string().min(1),
  order_id:           nullableString,
  last_status:        nullableString,
  date_last_status:   nullableString,
  date_creation:      nullableString,
  from_wilaya_id:     looseNumber,
  from_wilaya_name:   nullableString,
  to_wilaya_id:       looseNumber,
  to_wilaya_name:     nullableString,
  to_commune_id:      looseNumber,
  to_commune_name:    nullableString,
  is_stopdesk:        looseBoolean,
  stopdesk_id:        looseNumber,
  stopdesk_name:      nullableString,
  has_exchange:       looseBoolean,
  is_exchange:        looseBoolean,
  parcel_sub_type:    nullableString,
  product_list:       nullableString,
  product_to_collect: nullableString,
  price:              looseNumber,
  declared_value:     looseNumber,
  do_insurance:       looseBoolean,
  freeshipping:       looseBoolean,
  length:             looseNumber,
  width:              looseNumber,
  height:             looseNumber,
  weight:             looseNumber,
})

export type YalidineParcel = z.infer<typeof ParcelSchema>

/** GET /parcels?order_id= : colis de cette commande (première pages seulement). Lève. */
export async function findParcelsByOrderId(
  auth:    YalidineAuth,
  orderId: string,
  options: { signal?: AbortSignal } = {},
): Promise<Page<YalidineParcel>> {
  return yalidineList('parcels', auth, ParcelSchema, { query: { order_id: orderId }, signal: options.signal, maxPages: 1 })
}

// GET /parcels/:tracking : la doc montre un objet colis (§3.8) ; une liste
// `data` d'un seul élément est aussi acceptée, par prudence. Liste `data`
// VIDE : colis inconnu de ce compte (`null`). Yalidine et Guepex répondent
// ainsi, en HTTP 200 (`{ total_data: 0, data: [] }`), et non par un 404.
const SingleParcelSchema = z.unknown().transform((v, ctx): YalidineParcel | null => {
  const list = v && typeof v === 'object' && Array.isArray((v as { data?: unknown }).data)
    ? (v as { data: unknown[] }).data
    : null
  if (list && list.length === 0) return null
  const parsed = ParcelSchema.safeParse(list ? list[0] : v)
  if (!parsed.success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'parcel' })
    return z.NEVER
  }
  return parsed.data
})

/**
 * GET /parcels/:tracking. Lève un `YalidineError`. Colis inconnu (liste vide
 * en HTTP 200, ou 404) : `YalidineError` `unexpected` de statut 404, dans les
 * deux cas, pour que l'appelant n'ait qu'un cas « introuvable » à traiter.
 */
export async function getParcel(
  auth:     YalidineAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<YalidineParcel> {
  const parcel = await yalidineRequest(`parcels/${encodeURIComponent(tracking)}`, auth, SingleParcelSchema, { signal: options.signal })
  if (!parcel) throw new YalidineError('unexpected', 404)
  return parcel
}

const HistorySchema = z.object({
  status:      nullableString,
  date_status: nullableString,
  reason:      nullableString,
})

export type YalidineHistoryEntry = z.infer<typeof HistorySchema>

/** GET /histories/:tracking : historique des statuts. Lève un `YalidineError`. */
export async function getParcelHistory(
  auth:     YalidineAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<YalidineHistoryEntry[]> {
  const page = await yalidineList(`histories/${encodeURIComponent(tracking)}`, auth, HistorySchema, options)
  return page.items
}

/**
 * GET /parcels?order_id=&is_exchange=1 : colis annexes d'échange de cette
 * commande. Filtre `is_exchange` documenté (doc §3.2 : « le colis est l'annexe
 * d'un échange ») ; le lien entre le colis annexe et son colis principal ne
 * l'est PAS (même order_id supposé) : l'appelant revérifie chaque colis.
 * Lève un `YalidineError`.
 */
export async function findExchangeParcels(
  auth:    YalidineAuth,
  orderId: string,
  options: { signal?: AbortSignal } = {},
): Promise<Page<YalidineParcel>> {
  return yalidineList('parcels', auth, ParcelSchema, {
    query: { order_id: orderId, is_exchange: '1' }, signal: options.signal, maxPages: 1,
  })
}

// ── Référentiel : wilayas, centres ──────────────────────────────────────────
// Création par noms, réponses par identifiants : ces listes font le lien.

const PlaceSchema = z.object({ id: looseNumber, name: nullableString })

export type YalidinePlace = z.infer<typeof PlaceSchema>

/** GET /wilayas. Lève un `YalidineError`. */
export async function listWilayas(auth: YalidineAuth): Promise<YalidinePlace[]> {
  return (await yalidineList('wilayas', auth, PlaceSchema)).items
}

const CenterSchema = z.object({
  center_id:    looseNumber,
  name:         nullableString,
  address:      nullableString,
  commune_id:   looseNumber,
  commune_name: nullableString,
  wilaya_id:    looseNumber,
  wilaya_name:  nullableString,
})

export type YalidineCenter = z.infer<typeof CenterSchema>

/**
 * GET /centers?wilaya_id= : points relais (stop desks) de la wilaya, toutes les
 * pages. Champs documentés (doc §7) : `center_id` (= `stopdesk_id` du colis),
 * `name`, `address`, commune, wilaya. Un centre d'une autre wilaya (filtre
 * ignoré par l'API) est écarté. Liste incomplète : erreur, jamais une liste
 * tronquée présentée comme entière. Lève un `YalidineError`.
 */
export async function listCenters(auth: YalidineAuth, wilayaId: number): Promise<YalidineCenter[]> {
  const page = await yalidineList('centers', auth, CenterSchema, { query: { wilaya_id: String(wilayaId) } })
  if (page.hasMore) throw new YalidineError('unexpected')
  return page.items.filter((c) => c.center_id !== null && (c.wilaya_id === null || c.wilaya_id === wilayaId))
}

/**
 * GET /centers?center_id= : un point relais ; null s'il n'est pas dans la
 * réponse. Lève un `YalidineError`.
 */
export async function findCenter(
  auth:     YalidineAuth,
  centerId: number,
  options:  { signal?: AbortSignal } = {},
): Promise<YalidineCenter | null> {
  const page = await yalidineList('centers', auth, CenterSchema, {
    query: { center_id: String(centerId) }, signal: options.signal, maxPages: 1,
  })
  return page.items.find((c) => c.center_id === centerId) ?? null
}

// ── Tarifs ───────────────────────────────────────────────────────────────────

const CommuneFeeSchema = z.object({ commune_id: looseNumber, express_desk: looseNumber })

const FeesSchema = z.object({
  oversize_fee: looseNumber,
  // Objet indexé par id de commune (doc §7) ; un tableau est aussi accepté.
  per_commune:  z.union([z.record(CommuneFeeSchema), z.array(CommuneFeeSchema)]),
})

/** Tarifs stop desk d'un trajet entre deux wilayas. */
export interface YalidineDeskFees {
  /** Tarif stop desk (`express_desk`) par id de commune, hors surpoids. */
  byCommune:   Map<number, number>
  /** Supplément par kg au-delà de 5 kg ; null : inconnu. */
  oversizeFee: number | null
}

/** GET /fees/?from_wilaya_id=&to_wilaya_id= (doc §7). Lève un `YalidineError`. */
export async function getDeskFees(
  auth:         YalidineAuth,
  fromWilayaId: number,
  toWilayaId:   number,
  options:      { signal?: AbortSignal } = {},
): Promise<YalidineDeskFees> {
  const fees = await yalidineRequest('fees/', auth, FeesSchema, {
    query: { from_wilaya_id: String(fromWilayaId), to_wilaya_id: String(toWilayaId) }, signal: options.signal,
  })
  const byCommune = new Map<number, number>()
  for (const [key, c] of Object.entries(fees.per_commune)) {
    const id = c.commune_id ?? (Array.isArray(fees.per_commune) ? null : Number(key))
    if (id !== null && c.express_desk !== null && c.express_desk >= 0) byCommune.set(id, c.express_desk)
  }
  return { byCommune, oversizeFee: fees.oversize_fee }
}

// ── Création ─────────────────────────────────────────────────────────────────

/** Colis à créer (POST /parcels). Création par noms de wilaya et commune. */
export interface YalidineParcelInput {
  order_id:            string
  from_wilaya_name:    string
  firstname:           string
  familyname:          string
  contact_phone:       string
  address:             string
  to_wilaya_name:      string
  to_commune_name:     string
  product_list:        string
  price:               number
  do_insurance:        boolean
  declared_value:      number
  length:              number
  width:               number
  height:              number
  weight:              number
  freeshipping:        boolean
  is_stopdesk:         boolean
  stopdesk_id?:        number
  has_exchange:        boolean
  product_to_collect?: string
}

export interface YalidineCreated {
  tracking: string
}

const CreateEntrySchema = z.object({
  success:  looseBoolean,
  tracking: nullableString,
  message:  z.unknown().optional(),
}).passthrough()

/**
 * POST /parcels avec un seul colis. Le corps est un tableau ; la réponse est
 * indexée par `order_id`, avec un succès possible pour certains colis
 * seulement (doc §3.1) : l'entrée de CE colis fait foi. Refus explicite
 * (`success: false`) → `YalidineError` `unexpected` avec son motif, `refused`.
 * Entrée absente ou sans n° de suivi : issue inconnue (non `refused`).
 */
export async function createParcel(auth: YalidineAuth, parcel: YalidineParcelInput): Promise<YalidineCreated> {
  const res = await yalidineRequest('parcels', auth, z.record(z.unknown()), {
    method: 'POST', body: [parcel], readErrorDetail: true,
  })
  const entry = CreateEntrySchema.safeParse(res[parcel.order_id])
  if (!entry.success) throw new YalidineError('unexpected', 200)
  if (entry.data.success === false) {
    throw new YalidineError('unexpected', 200, cleanDetail(entry.data.message, auth.apiToken), true)
  }
  if (entry.data.success !== true || !entry.data.tracking) {
    throw new YalidineError('unexpected', 200, cleanDetail(entry.data.message, auth.apiToken))
  }
  return { tracking: entry.data.tracking }
}

// ── Suppression ──────────────────────────────────────────────────────────────

/** Colis qui n'est plus « En préparation » : Yalidine (ou Guepex) ne le supprime pas. */
export class YalidineNotDeletableError extends YalidineError {
  constructor(readonly lastStatus: string | null, carrier: string = YALIDINE_API.name) {
    super('unexpected', undefined,
      `${carrier} ne supprime qu’un colis « ${YALIDINE_DELETABLE_STATUS} »${lastStatus ? ` ; celui-ci est « ${lastStatus} »` : ''}.`)
    this.name = 'YalidineNotDeletableError'
  }
}

const DeletionEntrySchema = z.object({ tracking: nullableString, deleted: looseBoolean }).passthrough()

/**
 * Entrée `{ tracking, deleted }` de CE colis. La doc donne ces deux champs par
 * colis, mais un exemple JSON invalide : l'enveloppe (objet seul, tableau, ou
 * objet indexé par tracking) n'est pas connue, les trois sont lues.
 */
function deletionEntry(res: unknown, tracking: string): { deleted: boolean | null } | null {
  const candidates: unknown[] = Array.isArray(res)
    ? res
    : res && typeof res === 'object'
      ? [res, (res as Record<string, unknown>)[tracking], ...Object.values(res as Record<string, unknown>)]
      : []
  for (const c of candidates) {
    const parsed = DeletionEntrySchema.safeParse(c)
    if (parsed.success && parsed.data.tracking === tracking) return { deleted: parsed.data.deleted }
  }
  // Une seule entrée sans tracking lisible : la sienne.
  if (Array.isArray(res) && res.length === 1) {
    const only = DeletionEntrySchema.safeParse(res[0])
    if (only.success && only.data.tracking === null) return { deleted: only.data.deleted }
  }
  return null
}

/**
 * DELETE /parcels/:tracking (doc §3.4). Yalidine ne supprime qu'un colis
 * « En préparation » : le statut est relu d'abord (GET /parcels/:tracking) et,
 * s'il est autre, la suppression n'est pas tentée (`YalidineNotDeletableError`).
 *
 * Réponse : `{ tracking, deleted }` pour ce colis. Supprimé seulement si
 * `deleted` vaut true ; `false` (suppression impossible, colis inexistant ou
 * déjà supprimé, d'après la doc) ou entrée introuvable → `YalidineError`
 * `unexpected`. Refus 4xx : motif lu. Lève un `YalidineError`.
 */
export async function deleteParcel(
  auth:     YalidineAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<void> {
  const parcel = await getParcel(auth, tracking, options)
  if (!isYalidineDeletableStatus(parcel.last_status)) throw new YalidineNotDeletableError(parcel.last_status, apiOf(auth).name)

  const res = await yalidineRequest(`parcels/${encodeURIComponent(tracking)}`, auth, z.unknown(), {
    method: 'DELETE', signal: options.signal, readErrorDetail: true,
  })
  const entry = deletionEntry(res, tracking)
  if (!entry) throw new YalidineError('unexpected', 200)
  if (entry.deleted !== true) {
    throw new YalidineError('unexpected', 200,
      `${apiOf(auth).name} n’a pas supprimé le colis (suppression impossible, colis inexistant ou déjà supprimé).`)
  }
}
