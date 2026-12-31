// lib/delivery/ecotrack/client.ts — Flowmerce
//
// Client HTTP de l'API Ecotrack v1 (docs/livraison/ecotrack-api.md, doc
// officielle lue le 13/12/2026). STRICTEMENT SERVEUR : il manipule le token
// API du marchand.
//
// Base : https://<hôte de la société>/api/v1/. L'hôte vient TOUJOURS de la
// liste des sociétés (companies.ts), choisie par sa clé : jamais d'une saisie,
// jamais des identifiants. Toute URL qui sortirait de cette base est refusée.
// Authentification : `Authorization: Bearer <token>`.
//
// Corps des POST : JSON (la doc liste les paramètres sans préciser
// l'encodage ; supposé accepté, comme pour toute API Laravel).
//
// Erreurs (doc §2) :
//   · 401 / 403 : token refusé ;
//   · 422 : `{"message", "errors": {champ: [...]}}`, motif lu ;
//   · 429 : `{"message": "Too Many Attempts."}` + `Retry-After` : UNE nouvelle
//     tentative si l'attente est courte, sinon `rate_limited` ;
//   · ERREUR MÉTIER EN HTTP 200 : `{"success": false, "error": 10001|10002|
//     10003, "message"}`. `success` est testé sur TOUTE réponse : un 200 n'est
//     jamais tenu pour un succès s'il porte `success: false`.
// Quotas (50/min, 1 500/h, 15 000/jour) : place réservée avant chaque appel
// (rate-limit.ts).
//
// Sécurité : le token ne figure ni dans un journal, ni dans un message
// d'erreur. Seule exception documentée : GET validate/token, dont la doc
// prévoit le paramètre `api_token` dans l'URL.

import { z } from 'zod'
import { DeliveryProviderError, UNREADABLE_BODY, withDiagnostic, type DeliveryErrorCode } from '@/lib/delivery/errors'
import { ecotrackApiBaseUrl, type EcotrackCompany } from './companies'
import { ecotrackAccountKey, ecotrackLimiter, EcotrackQuotaError } from './rate-limit'

const TIMEOUT_MS = 10_000
/** Attente maximale acceptée sur un 429 avant l'unique nouvelle tentative. */
export const ECOTRACK_MAX_RETRY_AFTER_MS = 10_000
/** Attente sur un 429 sans `Retry-After` lisible. */
const DEFAULT_RETRY_AFTER_MS = 1_000

/** Codes d'erreur métier documentés (réponses HTTP 200, `success: false`). */
export const ECOTRACK_BUSINESS_ERRORS = {
  10001: 'Commande non modifiable',
  10002: 'Pas de livraison pour la wilaya sélectionnée',
  10003: 'Le retour ne peut pas etre demandé pour cette commande',
} as const

export class EcotrackError extends DeliveryProviderError {
  constructor(
    code: DeliveryErrorCode,
    /** Nom de la société, pour les messages affichés (jamais un secret). */
    readonly carrier: string,
    status?: number,
    detail?: string,
    /** Code métier Ecotrack (`error`) d'une réponse `success: false`. */
    readonly apiCode?: number,
    /** Réponse `success: false` : refus explicite, rien n'a été créé. */
    refused = false,
  ) {
    super(code, `${carrier} (Ecotrack) : ${code}${status ? ` (HTTP ${status})` : ''}${apiCode ? ` [${apiCode}]` : ''}`, status, detail, refused)
    this.name = 'EcotrackError'
  }
}

/** Accès d'un marchand : sa société (donc l'hôte) et son token. */
export interface EcotrackAuth {
  company:  EcotrackCompany
  apiToken: string
}

// ── Requête ──────────────────────────────────────────────────────────────────

/** Paramètres de requête, dans l'ordre ; une clé peut se répéter (`trackings[]`). */
export type EcotrackQuery = ReadonlyArray<readonly [string, string]>

interface RequestOptions {
  method?: 'GET' | 'POST'
  body?:   unknown
  query?:  EcotrackQuery
  signal?: AbortSignal
  /** N'ajoute pas l'en-tête Authorization (vérification d'un hôte sans token). */
  anonymous?: boolean
}

const DETAIL_MAX = 400

function mapStatus(status: number): DeliveryErrorCode {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/** Motif lisible d'un refus (`message`, `errors`), sans le token, tronqué. */
export function ecotrackRefusalDetail(raw: unknown, apiToken: string): string | undefined {
  const parts: string[] = []
  const collect = (v: unknown, depth = 0) => {
    if (depth > 3 || v === null || v === undefined) return
    if (typeof v === 'string') { if (v.trim()) parts.push(v.trim()); return }
    if (Array.isArray(v)) { v.forEach((x) => collect(x, depth + 1)); return }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      collect(o.message, depth + 1)
      if (o.errors && typeof o.errors === 'object') Object.values(o.errors).forEach((x) => collect(x, depth + 1))
    }
  }
  collect(raw)
  let detail = [...new Set(parts)].join(' · ').replace(/\s+/g, ' ').trim()
  if (apiToken) detail = detail.split(apiToken).join('••••')
  if (!detail) return undefined
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail
}

/** `Retry-After` en millisecondes : secondes ou date HTTP ; null si illisible. */
export function ecotrackRetryAfterMs(header: string | null, now: number = Date.now()): number | null {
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

/** URL d'un chemin relatif à /api/v1/ de la société ; null s'il sort de l'API. */
export function resolveEcotrackUrl(company: EcotrackCompany, path: string): URL | null {
  const baseUrl = ecotrackApiBaseUrl(company)
  let url: URL
  try {
    url = new URL(path.replace(/^\/+/, ''), baseUrl)
  } catch {
    return null
  }
  const base = new URL(baseUrl)
  return url.protocol === 'https:' && url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url : null
}

/** Réponse `success: false` (erreur métier, même en HTTP 200) ; null sinon. */
function businessError(json: unknown): { code: number | undefined; message: unknown } | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const o = json as Record<string, unknown>
  if (o.success !== false && o.success !== 'false' && o.success !== 0) return null
  const code = typeof o.error === 'number' ? o.error : typeof o.error === 'string' && /^\d+$/.test(o.error) ? Number(o.error) : undefined
  return { code, message: o.message }
}

/**
 * Appel à l'API Ecotrack de la société. `path` : chemin relatif à /api/v1/
 * (`get/orders`). Lève toujours un `EcotrackError`.
 */
export async function ecotrackRequest<T>(
  path:    string,
  auth:    EcotrackAuth,
  schema:  z.ZodType<T, z.ZodTypeDef, unknown>,
  options: RequestOptions = {},
): Promise<T> {
  const carrier = auth.company.name
  const url = resolveEcotrackUrl(auth.company, path)
  if (!url) throw new EcotrackError('unexpected', carrier)
  for (const [k, v] of options.query ?? []) url.searchParams.append(k, v)

  const headers: Record<string, string> = { Accept: 'application/json' }
  if (!options.anonymous) headers.Authorization = `Bearer ${auth.apiToken}`
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  const limiter = ecotrackLimiter()
  const account = ecotrackAccountKey(auth.company.host, options.anonymous ? '' : auth.apiToken)

  let res: Response | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await limiter.acquire(account, { signal: options.signal })
    } catch (err) {
      throw new EcotrackError(err instanceof EcotrackQuotaError ? 'rate_limited' : 'timeout', carrier)
    }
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
      throw new EcotrackError(signal.aborted ? 'timeout' : 'unreachable', carrier)
    }

    if (res.status !== 429) break

    // Quota dépassé : le compte est bloqué le temps demandé ; une seule
    // nouvelle tentative si l'attente est courte.
    const wait = ecotrackRetryAfterMs(res.headers.get('retry-after'))
    await res.body?.cancel().catch(() => {})
    limiter.block(account, wait ?? 60_000)
    if (attempt === 1 || wait === null || wait > ECOTRACK_MAX_RETRY_AFTER_MS) {
      throw new EcotrackError('rate_limited', carrier, 429)
    }
    try {
      await sleep(wait, options.signal)
    } catch {
      throw new EcotrackError('timeout', carrier)
    }
  }
  res = res!

  let json: unknown = null
  let readable = true
  try {
    const text = (await res.text()).slice(0, 2_000_000)
    json = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    readable = false
  }

  // Diagnostic d'une réponse inattendue : journal seulement (`withDiagnostic`).
  const secrets = [auth.apiToken]
  const body    = readable ? json : UNREADABLE_BODY

  if (!res.ok) {
    const code = mapStatus(res.status)
    const detail = code === 'unexpected' && res.status >= 400 && res.status < 500 && readable
      ? ecotrackRefusalDetail(json, auth.apiToken)
      : undefined
    throw withDiagnostic(new EcotrackError(code, carrier, res.status, detail), body, secrets)
  }
  if (!readable) throw withDiagnostic(new EcotrackError('unexpected', carrier, res.status), body, secrets)

  // Erreur métier en HTTP 200 : toujours testée.
  const business = businessError(json)
  if (business) {
    const known = business.code !== undefined
      ? (ECOTRACK_BUSINESS_ERRORS as Record<number, string>)[business.code]
      : undefined
    const detail = ecotrackRefusalDetail({ message: business.message }, auth.apiToken) ?? known
    throw withDiagnostic(new EcotrackError('unexpected', carrier, res.status, detail, business.code, true), body, secrets)
  }

  const parsed = schema.safeParse(json)
  if (!parsed.success) throw withDiagnostic(new EcotrackError('unexpected', carrier, res.status), body, secrets)
  return parsed.data
}

// ── Valeurs souples ──────────────────────────────────────────────────────────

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

/** Indicateur 0 / 1 (nombre, chaîne ou booléen) ; null : absent ou illisible. */
const looseFlag = z.unknown().transform((v): 0 | 1 | null =>
  v === 1 || v === '1' || v === true ? 1 : v === 0 || v === '0' || v === false ? 0 : null)

// ── Vérification du token ────────────────────────────────────────────────────

export type TokenCheck = 'VALID_TOKEN' | 'INVALID_TOKEN' | 'TOKEN_NOT_ALLOWED'
const TOKEN_CHECKS: readonly TokenCheck[] = ['VALID_TOKEN', 'INVALID_TOKEN', 'TOKEN_NOT_ALLOWED']

/**
 * Réponse de validate/token : la doc donne les trois valeurs, pas la forme
 * exacte du corps. La valeur est cherchée dans une chaîne nue ou parmi les
 * valeurs texte d'un objet (deux niveaux au plus) ; aucune clé n'est supposée.
 */
export function readTokenCheck(raw: unknown): TokenCheck | null {
  const found: TokenCheck[] = []
  const visit = (v: unknown, depth: number) => {
    if (typeof v === 'string') {
      const t = v.trim().toUpperCase() as TokenCheck
      if (TOKEN_CHECKS.includes(t)) found.push(t)
      return
    }
    if (depth >= 2 || !v || typeof v !== 'object') return
    for (const x of Array.isArray(v) ? v : Object.values(v)) visit(x, depth + 1)
  }
  visit(raw, 0)
  // Plusieurs valeurs différentes : réponse ambiguë, rien n'est conclu.
  return found.length > 0 && found.every((f) => f === found[0]) ? found[0] : null
}

export type VerifyCredentialsResult =
  | { ok: true; accountName: null }
  | { ok: false; reason: 'invalid_key' | 'not_allowed' | 'api_not_found' | 'rate_limited' | 'unreachable' | 'unexpected' }

/**
 * GET validate/token?api_token= sur l'hôte de la société (doc §2), Bearer
 * aussi envoyé. VALID_TOKEN : accepté ; INVALID_TOKEN ou 401/403 : refusé ;
 * TOKEN_NOT_ALLOWED : token sans accès API ; 404 : pas d'API à l'adresse de la
 * liste (companies.ts), que le marchand ne peut pas corriger. Aucun nom de compte n'est
 * documenté : aucun n'est lu. Ne lève jamais.
 */
export async function verifyEcotrackToken(auth: EcotrackAuth): Promise<VerifyCredentialsResult> {
  try {
    const raw = await ecotrackRequest('validate/token', auth, z.unknown(), { query: [['api_token', auth.apiToken]] })
    switch (readTokenCheck(raw)) {
      case 'VALID_TOKEN':       return { ok: true, accountName: null }
      case 'INVALID_TOKEN':     return { ok: false, reason: 'invalid_key' }
      case 'TOKEN_NOT_ALLOWED': return { ok: false, reason: 'not_allowed' }
      default:                  return { ok: false, reason: 'unexpected' }
    }
  } catch (err) {
    if (!(err instanceof EcotrackError)) return { ok: false, reason: 'unexpected' }
    if (err.status === 404) return { ok: false, reason: 'api_not_found' }
    switch (err.code) {
      case 'unauthorized': return { ok: false, reason: 'invalid_key' }
      case 'rate_limited': return { ok: false, reason: 'rate_limited' }
      case 'timeout':
      case 'unreachable':  return { ok: false, reason: 'unreachable' }
      default:             return { ok: false, reason: 'unexpected' }
    }
  }
}

// ── Commandes (get/orders) ───────────────────────────────────────────────────

/** Champs documentés de get/orders (doc §4) seulement. */
const OrderSchema = z.object({
  tracking:         z.string().trim().min(1),
  reference:        nullableString,
  client:           nullableString,
  phone:            nullableString,
  phone_2:          nullableString,
  adresse:          nullableString,
  /** Nom ; absent chez certaines sociétés (Anderson, 31/12/2026), qui ne donnent que `commune_id`. */
  commune:          nullableString,
  /** Non documenté, renvoyé par Anderson (31/12/2026) : 1 stop desk, 0 domicile. */
  stop_desk:        looseFlag,
  wilaya_id:        looseNumber,
  montant:          looseNumber,
  tarif_prestation: looseNumber,
  tarif_retour:     looseNumber,
  type_id:          looseNumber,
  created_at:       nullableString,
  status:           nullableString,
  /** Forme non documentée : seul un texte est exploité (products.ts). */
  products:         z.unknown(),
}).passthrough()

export type EcotrackOrder = z.infer<typeof OrderSchema>

/** Commande lisible ; les autres sont écartées (une seule illisible ne bloque pas la liste). */
const orderList = z.array(z.unknown()).transform((items) =>
  items.flatMap((x) => {
    const parsed = OrderSchema.safeParse(x)
    return parsed.success ? [parsed.data] : []
  }))

/** Page Laravel : `current_page`, `data`, `last_page`, `next_page_url` (doc §2). */
const OrdersPageSchema = z.object({
  data:          orderList,
  current_page:  looseNumber,
  last_page:     looseNumber,
  next_page_url: z.unknown().optional(),
}).passthrough().transform((r) => ({
  orders:  r.data,
  hasMore: (typeof r.next_page_url === 'string' && r.next_page_url.trim() !== '')
    || (r.current_page !== null && r.last_page !== null && r.current_page < r.last_page),
}))

export interface OrdersPage {
  orders:  EcotrackOrder[]
  hasMore: boolean
}

/**
 * GET get/orders : 40 commandes par page, filtres `page`, `start_date`,
 * `end_date` (Y-m-d, date de création), `tracking` (doc §4). Lève.
 */
export async function getOrdersPage(
  auth:    EcotrackAuth,
  params:  { page: number; startDate?: string; endDate?: string; tracking?: string },
  options: { signal?: AbortSignal } = {},
): Promise<OrdersPage> {
  const query: [string, string][] = [['page', String(params.page)]]
  if (params.startDate) query.push(['start_date', params.startDate])
  if (params.endDate) query.push(['end_date', params.endDate])
  if (params.tracking) query.push(['tracking', params.tracking])
  return ecotrackRequest('get/orders', auth, OrdersPageSchema, { query, signal: options.signal })
}

/** Commande par son n° de suivi (get/orders?tracking=) ; null si absente (archivée ?). Lève. */
export async function getOrderByTracking(
  auth:     EcotrackAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<EcotrackOrder | null> {
  const page = await getOrdersPage(auth, { page: 1, tracking }, options)
  return page.orders.find((o) => o.tracking === tracking) ?? null
}

// ── Historique (get/tracking/info, get/trackings/info) ───────────────────────

const ActivitySchema = z.object({
  date:         nullableString,
  time:         nullableString,
  status:       nullableString,
  scanLocation: nullableString.optional(),
}).passthrough()

export type EcotrackActivity = z.infer<typeof ActivitySchema>

const activityList = z.unknown().transform((v): EcotrackActivity[] => {
  if (!Array.isArray(v)) return []
  return v.flatMap((x) => {
    const parsed = ActivitySchema.safeParse(x)
    return parsed.success ? [parsed.data] : []
  })
})

/** Champs documentés de get/tracking/info (doc §6). */
const TrackingInfoSchema = z.object({
  recipientName:    nullableString,
  shippedBy:        nullableString,
  originCity:       nullableString,
  destLocationCity: nullableString,
  activity:         activityList,
}).passthrough()

export interface EcotrackTrackingInfo {
  /** Le corps porte au moins un champ documenté (sinon : colis inconnu). */
  known:    boolean
  activity: EcotrackActivity[]
}

function toTrackingInfo(raw: unknown): EcotrackTrackingInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const parsed = TrackingInfoSchema.safeParse(raw)
  if (!parsed.success) return null
  const o = raw as Record<string, unknown>
  const known = Array.isArray(o.activity)
    || ['recipientName', 'shippedBy', 'originCity', 'destLocationCity'].some((k) => k in o)
  return { known, activity: parsed.data.activity }
}

/** GET get/tracking/info?tracking= : historique d'un colis. Lève. */
export async function getTrackingInfo(
  auth:     EcotrackAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<EcotrackTrackingInfo> {
  const raw = await ecotrackRequest('get/tracking/info', auth, z.unknown(), { query: [['tracking', tracking]], signal: options.signal })
  const info = toTrackingInfo(raw)
  if (!info) throw new EcotrackError('unexpected', auth.company.name, 200)
  return info
}

/** Lot maximal de get/trackings/info (doc §3). */
export const ECOTRACK_TRACKINGS_BATCH = 100

/**
 * Réponse de get/trackings/info : la doc ne décrit pas sa forme exacte (seuls
 * les libellés de `status` et les valeurs d'`activity`). Formes lues (SUPPOSÉES) :
 *   · objet indexé par n° de suivi : `{ "<tracking>": { activity: [...] } }` ;
 *   · liste d'objets portant `tracking` et `activity` (nue ou sous `data`).
 * Seuls les n° demandés sont gardés.
 */
export function readTrackingsInfo(raw: unknown, requested: readonly string[]): Map<string, EcotrackActivity[]> {
  const wanted = new Set(requested)
  const out = new Map<string, EcotrackActivity[]>()
  const take = (tracking: unknown, value: unknown) => {
    if (typeof tracking !== 'string' || !wanted.has(tracking.trim()) || out.has(tracking.trim())) return
    const info = toTrackingInfo(value)
    if (info) out.set(tracking.trim(), info.activity)
  }
  const fromList = (list: unknown[]) => {
    for (const item of list) {
      if (item && typeof item === 'object' && !Array.isArray(item)) take((item as Record<string, unknown>).tracking, item)
    }
  }
  if (Array.isArray(raw)) fromList(raw)
  else if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>
    for (const t of wanted) if (t in o) take(t, o[t])
    if (Array.isArray(o.data)) fromList(o.data)
    else if (o.data && typeof o.data === 'object') for (const t of wanted) if (t in (o.data as object)) take(t, (o.data as Record<string, unknown>)[t])
  }
  return out
}

/** GET get/trackings/info?trackings[]= : historiques de 100 colis au plus. Lève. */
export async function getTrackingsInfo(
  auth:      EcotrackAuth,
  trackings: readonly string[],
  options:   { signal?: AbortSignal } = {},
): Promise<Map<string, EcotrackActivity[]>> {
  if (trackings.length === 0) return new Map()
  if (trackings.length > ECOTRACK_TRACKINGS_BATCH) throw new EcotrackError('unexpected', auth.company.name)
  const query = trackings.map((t) => ['trackings[]', t] as const)
  const raw = await ecotrackRequest('get/trackings/info', auth, z.unknown(), { query, signal: options.signal })
  return readTrackingsInfo(raw, trackings)
}

// ── Mode de livraison d'un colis (get/orders/status) ─────────────────────────
//
// Doc §4 : get/orders/status (paramètres `api_token`, `trackings`, `status`)
// renvoie notamment `desk_phone`, `desk_commune`, `desk_map_link`,
// `desk_address`. C'est la seule lecture documentée qui dise si un colis
// part en bureau. Appelée seulement si get/orders ne renvoie pas `stop_desk`
// (non documenté, mais renvoyé par Anderson, qui répond ici 422).
// NON DOCUMENTÉ, donc supposé et lu avec tolérance :
//   - format de `trackings` : un seul n° est demandé, la question d'une liste
//     (virgules ou `trackings[]`) ne se pose pas ;
//   - `status` non envoyé (filtre facultatif supposé) ;
//   - forme de la réponse : l'enregistrement seul, une liste, `data`, ou un
//     objet indexé par n° de suivi.
// Un enregistrement introuvable ou ambigu donne null : « mode non détecté ».

/** Champs documentés de get/orders/status propres au bureau (stop desk). */
export const ECOTRACK_DESK_FIELDS = ['desk_commune', 'desk_address', 'desk_phone', 'desk_map_link'] as const
/** Champs documentés de get/orders/status : reconnaître un enregistrement. */
const ORDER_STATUS_FIELDS = ['status', 'order_id', 'driver_phone', 'estimated_fee', 'activity', ...ECOTRACK_DESK_FIELDS]

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)
const isStatusRecord = (v: unknown): v is Rec => isRec(v) && ORDER_STATUS_FIELDS.some((k) => k in v)

/** Enregistrement de get/orders/status pour CE n° de suivi ; null si absent ou ambigu. */
export function readOrderStatusRecord(raw: unknown, tracking: string): Rec | null {
  if (isRec(raw) && isStatusRecord(raw[tracking])) return raw[tracking] as Rec
  if (isRec(raw) && 'data' in raw) return readOrderStatusRecord(raw.data, tracking)
  if (isStatusRecord(raw)) return raw
  const candidates = (Array.isArray(raw) ? raw : isRec(raw) ? Object.values(raw) : []).filter(isStatusRecord)
  if (candidates.length === 1) return candidates[0]
  // Plusieurs enregistrements : seul celui qui porte ce n° est retenu.
  const mine = candidates.filter((c) => c.tracking === tracking || c.order_id === tracking)
  return mine.length === 1 ? mine[0] : null
}

const filled = (v: unknown) =>
  (typeof v === 'string' && v.trim() !== '' && v.trim() !== '-') || (typeof v === 'number' && v !== 0)

/** 1 : stop desk (un champ de bureau est renseigné), 0 : domicile. */
export function stopDeskOfStatusRecord(record: Rec): 0 | 1 {
  return ECOTRACK_DESK_FIELDS.some((k) => filled(record[k])) ? 1 : 0
}

/**
 * GET get/orders/status pour un colis : 1 (stop desk), 0 (domicile), null si
 * l'enregistrement n'a pas été trouvé dans la réponse. Lève sur une erreur
 * Ecotrack (dont `success: false`).
 */
export async function getOrderStopDesk(
  auth:     EcotrackAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<0 | 1 | null> {
  const raw = await ecotrackRequest('get/orders/status', auth, z.unknown(), {
    // `api_token` est un paramètre documenté de cet endpoint (comme validate/token).
    query:  [['api_token', auth.apiToken], ['trackings', tracking]],
    signal: options.signal,
  })
  const record = readOrderStatusRecord(raw, tracking)
  return record ? stopDeskOfStatusRecord(record) : null
}

// ── Communes (get/communes) ──────────────────────────────────────────────────

/** `nom` est gardé tel quel : c'est la valeur à renvoyer à create/order. */
const CommuneSchema = z.object({
  nom:           z.string().refine((s) => s.trim() !== ''),
  wilaya_id:     looseNumber,
  has_stop_desk: looseFlag,
  is_active:     looseFlag,
}).passthrough()

export interface EcotrackCommune {
  name:        string
  hasStopDesk: boolean
}

/**
 * GET get/communes?wilaya_id= : communes ACTIVES de cette wilaya, triées par
 * nom, sans doublon. La doc montre une liste ou un objet indexé (« 0 », « 1 »…) :
 * les deux sont lus. Aucun identifiant n'est renvoyé : `commune_id` d'une
 * commande ne peut pas être traduit. Lève sur une erreur Ecotrack.
 */
export async function getCommunes(auth: EcotrackAuth, wilayaId: number): Promise<EcotrackCommune[]> {
  const raw = await ecotrackRequest('get/communes', auth, z.unknown(), { query: [['wilaya_id', String(wilayaId)]] })
  const byName = new Map<string, EcotrackCommune>()
  for (const item of raw && typeof raw === 'object' ? Object.values(raw) : []) {
    const c = CommuneSchema.safeParse(item)
    if (!c.success || c.data.wilaya_id !== wilayaId || c.data.is_active !== 1) continue
    const key = c.data.nom.trim()
    const hasStopDesk = c.data.has_stop_desk === 1 || !!byName.get(key)?.hasStopDesk
    byName.set(key, { name: c.data.nom, hasStopDesk })
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'))
}

// ── Tarifs (get/fees) ────────────────────────────────────────────────────────

/** Clés documentées de get/fees (doc §8), faute de frappe « echnage » comprise. */
export type EcotrackFeeKind = 'livraison' | 'pickup' | 'echnage' | 'recouvrement' | 'retours'

const FeeSchema = z.object({ wilaya_id: looseNumber, tarif: looseNumber, tarif_stopdesk: looseNumber }).passthrough()

/** Tarifs domicile et stop desk d'une prestation vers une wilaya (null : inconnu). Lève sur une erreur Ecotrack. */
export async function getFees(
  auth:     EcotrackAuth,
  kind:     EcotrackFeeKind,
  wilayaId: number,
): Promise<{ home: number | null; stopDesk: number | null }> {
  const raw = await ecotrackRequest('get/fees', auth, z.unknown())
  const list = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)[kind] : undefined
  const price = (v: number | null) => (v !== null && v >= 0 ? v : null)
  if (Array.isArray(list)) {
    for (const item of list) {
      const fee = FeeSchema.safeParse(item)
      if (fee.success && fee.data.wilaya_id === wilayaId) return { home: price(fee.data.tarif), stopDesk: price(fee.data.tarif_stopdesk) }
    }
  }
  return { home: null, stopDesk: null }
}

// ── Création et validation ───────────────────────────────────────────────────

/** Type d'opération Ecotrack (doc §4). */
export const ECOTRACK_ORDER_TYPE = { LIVRAISON: 1, ECHANGE: 2, PICKUP: 3, RECOUVREMENT: 4 } as const

/** Commande à créer (POST create/order, doc §4). Champs documentés uniquement. */
export interface EcotrackOrderInput {
  reference:            string
  nom_client:           string
  telephone:            string
  telephone_2?:         string
  adresse:              string
  commune:              string
  code_wilaya:          number
  montant:              number
  remarque?:            string
  produit?:             string
  produit_a_recuperer?: string
  type:                 1 | 2 | 3 | 4
  stop_desk:            0 | 1
}

const CreatedSchema = z.object({ success: z.unknown().optional(), tracking: z.string().trim().min(1) }).passthrough()

/**
 * POST create/order : une commande par requête. Succès
 * `{"success": true, "tracking"}` ; `success: false` (ex. 10002) ou 422 :
 * `EcotrackError` avec son motif. Lève.
 */
export async function createOrder(auth: EcotrackAuth, input: EcotrackOrderInput): Promise<{ tracking: string }> {
  const res = await ecotrackRequest('create/order', auth, CreatedSchema, { method: 'POST', body: input })
  return { tracking: res.tracking }
}

/**
 * POST valid/order : valide et expédie (`ask_collection` 1 = demander un
 * ramassage). Avant cet appel, la commande reste « Prêt à expédier ». Lève.
 */
export async function validateOrder(auth: EcotrackAuth, tracking: string, askCollection: 0 | 1 = 1): Promise<void> {
  await ecotrackRequest('valid/order', auth, z.unknown(), { method: 'POST', body: { tracking, ask_collection: askCollection } })
}
