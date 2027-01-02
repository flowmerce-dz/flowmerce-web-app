// lib/delivery/maystro/client.ts — Flowmerce
//
// Client HTTP de l'API Maystro Delivery (docs/livraison/maystro-api.md).
// STRICTEMENT SERVEUR : il manipule la clé API du marchand.
//
// Base FIXE, choisie dans config.ts. Authentification : en-tête `X-API-KEY`
// (`ak_<n° de boutique>_…`, valable 90 jours). L'ancien jeton de boutique
// (`Authorization: Token`) est obsolète chez Maystro : jamais utilisé.
// La barre oblique finale est OBLIGATOIRE sur chaque chemin.
//
// Quota : 300 requêtes par minute et par compte ; place réservée avant chaque
// appel (limiteur partagé avec Ecotrack, même logique). Délai : 30 s.
//
// Erreurs :
//   · 401 : clé absente, refusée, expirée ou révoquée ;
//   · 403 : la clé est BONNE mais il lui manque une autorisation (« scope »), ou
//     le compte n'a pas le droit. Ce n'est PAS une clé refusée : la connexion
//     ne passe pas « à reconnecter » ;
//   · 400 : refus, sous cinq formes différentes selon l'endpoint
//     (`collectErrors` les lit toutes). Codes stables pour les commandes ;
//   · 201 avec `{detail, code: 60}` : ÉCHEC malgré le statut, issue inconnue.
//     201 avec `success: false` : refus, rien n'a été créé.
//
// NON DOCUMENTÉ, isolé ici : la réponse de `GET /api/orders/` et de
// `GET /api/orders/{id}/`, et le filtre `display_id_or_external_id` (les
// autorisations `order_list` et `order_get` sont, elles, documentées). Le
// filtre n'est donc jamais cru sur parole : chaque commande reçue est comparée
// à la valeur cherchée, et une liste non lue jusqu'au bout est dite incomplète.
//
// Sécurité : la clé ne figure dans aucun journal, aucune URL, aucun message
// d'erreur ; elle est retirée du motif d'un refus.

import { createHash } from 'node:crypto'
import { DeliveryProviderError, UNREADABLE_BODY, withDiagnostic, type DeliveryErrorCode } from '@/lib/delivery/errors'
import { createEcotrackLimiter, EcotrackQuotaError } from '@/lib/delivery/ecotrack/rate-limit'
import { maystroApiBase } from './config'

export const MAYSTRO_CARRIER = 'Maystro Delivery'
const TIMEOUT_MS = 30_000
/** Quota documenté, par compte. */
export const MAYSTRO_RATE_LIMITS = [{ count: 300, windowMs: 60_000 }] as const
const DEFAULT_BLOCK_MS = 60_000
/** Commandes lues par page (200 au plus), et pages lues au plus par recherche. */
const SEARCH_PAGE_SIZE = 200
const SEARCH_MAX_PAGES = 2

/** Erreur d'une commande refusée : code documenté (10, 20, 30…) et texte. */
export interface MaystroOrderError {
  code:   number | null
  detail: string
}

export class MaystroError extends DeliveryProviderError {
  readonly carrier = MAYSTRO_CARRIER
  constructor(
    code: DeliveryErrorCode,
    status?: number,
    detail?: string,
    /** Motifs d'un refus, avec leur code quand l'API en donne un. */
    readonly orderErrors: readonly MaystroOrderError[] = [],
    /** Refus explicite : rien n'a été créé. */
    refused = false,
    /** HTTP 403 : la clé est bonne, mais n'a pas l'autorisation nécessaire. */
    readonly permissionMissing = false,
  ) {
    super(code, `Maystro Delivery : ${code}${status ? ` (HTTP ${status})` : ''}`, status, detail, refused)
    this.name = 'MaystroError'
  }
}

/** Accès d'un marchand. */
export interface MaystroAuth {
  apiKey: string
}

// ── Limiteur ─────────────────────────────────────────────────────────────────

let limiter = createEcotrackLimiter(MAYSTRO_RATE_LIMITS)

/** Tests : repart d'un limiteur vierge. */
export function resetMaystroLimiter(): void {
  limiter = createEcotrackLimiter(MAYSTRO_RATE_LIMITS)
}

/** Clé d'un compte : empreinte de la clé API (jamais la clé). */
function accountKey(apiKey: string): string {
  return `maystro|${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`
}

// ── Requête ──────────────────────────────────────────────────────────────────

interface RequestOptions {
  method?: 'GET' | 'POST'
  body?:   Record<string, unknown>
  query?:  Record<string, string>
  signal?: AbortSignal
}

const DETAIL_MAX = 400

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)

function mapStatus(status: number): DeliveryErrorCode {
  // 403 : autorisation manquante, jamais une clé refusée.
  if (status === 401) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/** Texte affichable au marchand : clé retirée, espaces réduits, tronqué. */
function cleanDetail(parts: readonly string[], auth: MaystroAuth): string | undefined {
  let detail = [...new Set(parts.map((p) => p.trim()).filter(Boolean))].join(' · ').replace(/\s+/g, ' ').trim()
  if (auth.apiKey) detail = detail.split(auth.apiKey).join('••••')
  if (!detail) return undefined
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail
}

/**
 * Motifs d'une réponse de refus, quelle que soit sa forme : `{errors: [{detail,
 * code}]}`, `[{detail, code}]`, `["texte"]`, `{champ: ["texte"]}`,
 * `{detail: ["texte"], code: ["90"]}`, `{error: "texte"}`.
 */
export function collectErrors(raw: unknown, depth = 0): MaystroOrderError[] {
  if (depth > 4) return []
  if (typeof raw === 'string') return raw.trim() ? [{ code: null, detail: raw.trim() }] : []
  if (Array.isArray(raw)) return raw.slice(0, 20).flatMap((v) => collectErrors(v, depth + 1))
  if (!isRec(raw)) return []
  if ('detail' in raw) {
    const code = looseNumber(Array.isArray(raw.code) ? raw.code[0] : raw.code)
    return collectErrors(raw.detail, depth + 1).map((e) => ({ ...e, code: e.code ?? code }))
  }
  return Object.entries(raw)
    .filter(([key]) => key !== 'code' && key !== 'status_code')
    .flatMap(([, v]) => collectErrors(v, depth + 1))
}

/** « Expected available in 12 seconds. » → 12 000 ms. */
function throttleMs(res: Response, content: string): number {
  const header = Number(res.headers.get('retry-after'))
  if (Number.isFinite(header) && header > 0) return header * 1000
  const seconds = Number(/(\d{1,5})\s*second/i.exec(content)?.[1])
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_BLOCK_MS
}

/** Appel à l'API Maystro. `path` : relatif, avec sa barre oblique finale. Lève toujours un `MaystroError`. */
export async function maystroRequest(path: string, auth: MaystroAuth, options: RequestOptions = {}): Promise<unknown> {
  const base = maystroApiBase()
  const url  = new URL(path.replace(/^\/+/, ''), base)
  if (url.origin !== new URL(base).origin || !url.pathname.startsWith('/api/') || !url.pathname.endsWith('/')) {
    throw new MaystroError('unexpected')
  }
  for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v)
  const headers: Record<string, string> = { Accept: 'application/json', 'X-API-KEY': auth.apiKey }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  const account = accountKey(auth.apiKey)
  try {
    await limiter.acquire(account, { signal: options.signal })
  } catch (err) {
    throw new MaystroError(err instanceof EcotrackQuotaError ? 'rate_limited' : 'timeout')
  }

  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const signal  = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  let res: Response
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
    throw new MaystroError(signal.aborted ? 'timeout' : 'unreachable')
  }

  let content: string
  try {
    content = (await res.text()).slice(0, 4_000_000)
  } catch {
    throw new MaystroError(signal.aborted ? 'timeout' : 'unreachable')
  }
  if (res.status === 429) {
    limiter.block(account, throttleMs(res, content))
    throw new MaystroError('rate_limited', 429)
  }

  let json: unknown = null
  let readable = true
  try {
    json = content.trim() === '' ? null : JSON.parse(content)
  } catch {
    readable = false
  }
  if (res.ok && readable) return json

  // Diagnostic d'une réponse inattendue : journal seulement (`withDiagnostic`).
  const secrets = [auth.apiKey]
  const code    = res.ok ? 'unexpected' : mapStatus(res.status)
  if (!readable) {
    throw withDiagnostic(new MaystroError(code, res.status, undefined, [], false, res.status === 403), UNREADABLE_BODY, secrets)
  }
  const errors = code === 'unexpected' ? collectErrors(json) : []
  const detail = cleanDetail(errors.map((e) => e.detail), auth)
  throw withDiagnostic(
    new MaystroError(code, res.status, detail, errors, false, res.status === 403),
    detail ? { message: detail } : json,
    secrets,
  )
}

// ── Valeurs souples ──────────────────────────────────────────────────────────

function looseNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

const text = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : typeof v === 'number' ? String(v) : null

const positiveId = (v: unknown): number | null => {
  const n = looseNumber(v)
  return n !== null && Number.isInteger(n) && n > 0 ? n : null
}

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isMaystroId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

// ── Commandes ────────────────────────────────────────────────────────────────

export interface MaystroOrderProduct {
  /** Identifiant du produit dans le catalogue Maystro ; null s'il n'est pas donné. */
  productId:   string | null
  description: string | null
  quantity:    number
  /** Commande d'échange : produit REPRIS au client, pas livré. */
  takenBack:   boolean
}

/** Commande Maystro : une livraison, un échange ou un remboursement. */
export interface MaystroOrder {
  id:             string
  /** N° de suivi (`display_id`). */
  displayId:      string | null
  externalId:     string | null
  status:         number | null
  customerName:   string | null
  phone:          string | null
  phone2:         string | null
  /** Vide pour un stop desk. */
  address:        string | null
  communeId:      number | null
  communeName:    string | null
  wilayaId:       number | null
  /** 1 : domicile ; 2 : stop desk ; 3 : point relais. */
  deliveryType:   number | null
  products:       MaystroOrderProduct[]
  deliveredAt:    string | null
  isRefund:       boolean
  /** Déjà échangée ou remboursée : Maystro n'accepte qu'une fois par commande. */
  alreadyHandled: boolean
  /** Boutique « Premium » (stock chez Maystro). null : inconnu. */
  stockManaged:   boolean | null
}

function toProducts(raw: Rec): MaystroOrderProduct[] {
  const rows = Array.isArray(raw.details) ? raw.details : listOf(raw.products)
  return rows.flatMap((r) => {
    if (!isRec(r)) return []
    const product   = isRec(r.product) ? r.product : null
    const productId = product ? product.id : r.product
    return [{
      productId:   isMaystroId(productId) ? productId : null,
      description: text(r.description) ?? text(product?.logistical_description) ?? text(r.logistical_description),
      quantity:    positiveId(r.quantity) ?? 1,
      takenBack:   r.is_exchange === true,
    }]
  })
}

/** Ligne de liste ou détail → commande ; null sans identifiant lisible. */
function toOrder(raw: unknown): MaystroOrder | null {
  if (!isRec(raw) || !isMaystroId(raw.id)) return null
  const store = isRec(raw.store) ? raw.store : null
  return {
    id:             raw.id,
    displayId:      text(raw.display_id),
    externalId:     text(raw.external_id) ?? text(raw.external_order_id),
    status:         looseNumber(raw.status),
    customerName:   text(raw.customer_name),
    phone:          text(raw.customer_phone),
    phone2:         text(raw.customer_phone2),
    address:        text(raw.destination_text),
    // `commune` est un identifiant ou un nom selon l'endpoint.
    communeId:      positiveId(raw.commune_id) ?? positiveId(raw.commune),
    communeName:    text(raw.commune_name) ?? (positiveId(raw.commune) === null ? text(raw.commune) : null),
    wilayaId:       positiveId(raw.wilaya_id) ?? positiveId(raw.wilaya),
    deliveryType:   looseNumber(raw.delivery_type),
    products:       toProducts(raw),
    deliveredAt:    text(raw.delivered_at),
    isRefund:       raw.is_refund === true,
    alreadyHandled: !!raw.exchanged_for_order || !!raw.refunded_for_order,
    stockManaged:   typeof store?.stock_managed === 'boolean' ? store.stock_managed : null,
  }
}

/** N° de suivi utilisable (`172316976800001`, préfixe « MD- » du bordereau retiré) ; null : aucun appel possible. */
export function cleanMaystroTracking(raw: string | null | undefined): string | null {
  const v = raw?.trim().toUpperCase().replace(/^MD-/, '')
  return v && /^[A-Z0-9][A-Z0-9-]{3,63}$/.test(v) ? v : null
}

/** GET /api/orders/{id}/ : une commande de ce compte. `null` : inconnue (404). Tout autre échec lève. */
export async function getMaystroOrder(
  auth:    MaystroAuth,
  id:      string,
  options: { signal?: AbortSignal } = {},
): Promise<MaystroOrder | null> {
  if (!isMaystroId(id)) return null
  let raw: unknown
  try {
    raw = await maystroRequest(`api/orders/${id}/`, auth, options)
  } catch (err) {
    if (err instanceof MaystroError && err.status === 404) return null
    throw err
  }
  const order = toOrder(raw)
  // Réponse d'une autre commande, ou sans identifiant : jamais retenue.
  if (!order || order.id.toLowerCase() !== id.toLowerCase()) {
    throw withDiagnostic(new MaystroError('unexpected', 200), raw, [auth.apiKey])
  }
  return order
}

export interface MaystroSearch {
  orders:   MaystroOrder[]
  /**
   * La liste a été lue jusqu'au bout, et chaque ligne comprise. false : des
   * commandes n'ont pas pu être comparées, l'absence de résultat ne prouve rien.
   */
  complete: boolean
}

/** Ligne comparable : elle porte le n° de suivi et la référence, même vides. */
const comparable = (row: unknown): boolean =>
  isRec(row) && isMaystroId(row.id) && 'display_id' in row && ('external_id' in row || 'external_order_id' in row)

/**
 * GET /api/orders/?display_id_or_external_id= : commandes dont le n° de suivi ou
 * la référence vaut EXACTEMENT `value` (`matches`, appliqué à chaque ligne :
 * le filtre n'est pas documenté). Lève.
 */
export async function searchMaystroOrders(
  auth:    MaystroAuth,
  value:   string,
  matches: (order: MaystroOrder) => boolean,
  options: { signal?: AbortSignal } = {},
): Promise<MaystroSearch> {
  const orders: MaystroOrder[] = []
  let understood = true
  for (let page = 1; page <= SEARCH_MAX_PAGES; page++) {
    const raw = await maystroRequest('api/orders/', auth, {
      query: {
        display_id_or_external_id: value,
        page_size:                 String(SEARCH_PAGE_SIZE),
        ...(page > 1 ? { page: String(page) } : {}),
      },
      signal: options.signal,
    })
    const rows = isRec(raw) ? raw.results : raw
    // Liste absente : on ne peut pas conclure « aucune commande ».
    if (!Array.isArray(rows)) throw withDiagnostic(new MaystroError('unexpected', 200), raw, [auth.apiKey])
    for (const row of rows) {
      understood &&= comparable(row)
      const order = toOrder(row)
      if (order && matches(order) && !orders.some((o) => o.id === order.id)) orders.push(order)
    }
    if (!isRec(raw) || !raw.next) return { orders, complete: understood }
  }
  return { orders, complete: false }
}

/** Étape du parcours d'une commande. */
export interface MaystroStep {
  status: number | null
  date:   string | null
}

/** GET /api/orders/history-order/{id}/ : parcours, du plus récent au plus ancien. Commande inconnue : vide. Lève. */
export async function getMaystroHistory(
  auth:    MaystroAuth,
  id:      string,
  options: { signal?: AbortSignal } = {},
): Promise<MaystroStep[]> {
  if (!isMaystroId(id)) return []
  const raw = await maystroRequest(`api/orders/history-order/${id}/`, auth, options)
  if (!Array.isArray(raw)) throw withDiagnostic(new MaystroError('unexpected', 200), raw, [auth.apiKey])
  return raw.flatMap((s) => (isRec(s) ? [{ status: looseNumber(s.status), date: text(s.created_at) }] : []))
}

// ── Destinations et tarifs ───────────────────────────────────────────────────

/** GET /api/base/wilayas/ : commune principale d'une wilaya (la seule avec un stop desk) ; null si inconnue. Lève. */
export async function getMaystroCenterCommune(auth: MaystroAuth, wilaya: number): Promise<number | null> {
  const row = listOf(await maystroRequest('api/base/wilayas/', auth)).find((w) => isRec(w) && positiveId(w.display_id) === wilaya)
  return isRec(row) ? positiveId(row.center_commune) : null
}

export interface MaystroCommune {
  id:   number
  name: string
}

/** GET /api/base/communes/ : communes d'une wilaya, triées. Lève. */
export async function getMaystroCommunes(auth: MaystroAuth, wilaya: number): Promise<MaystroCommune[]> {
  const raw = await maystroRequest('api/base/communes/', auth, { query: { wilaya: String(wilaya) } })
  const out: MaystroCommune[] = []
  for (const c of listOf(raw)) {
    // Le filtre du transporteur est revérifié : jamais une commune d'une autre wilaya.
    if (!isRec(c) || positiveId(c.wilaya) !== wilaya) continue
    const id   = positiveId(c.id)
    const name = text(c.name)
    if (id !== null && name && !out.some((o) => o.name === name)) out.push({ id, name })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
}

/** Tarif d'un mode de livraison vers une commune, en DA. */
export interface MaystroPrice {
  price:    number | null
  /** Plus petit montant à encaisser sans puiser dans le solde Maystro. */
  minTotal: number | null
}

export interface MaystroOptions {
  /** null : ce mode n'est pas proposé, ou sans tarif, pour cette commune. */
  home:     MaystroPrice | null
  stopDesk: MaystroPrice | null
}

/** GET /api/base/delivery-options/ : modes et tarifs de la boutique vers une commune. Lève. */
export async function getMaystroOptions(auth: MaystroAuth, commune: number): Promise<MaystroOptions> {
  const raw = await maystroRequest('api/base/delivery-options/', auth, { query: { commune: String(commune) } })
  const priceOf = (type: string): MaystroPrice | null => {
    const row = listOf(raw).find((o) => isRec(o) && o.type === type)
    if (!isRec(row)) return null
    const price = looseNumber(row.price)
    return price === null ? null : { price, minTotal: looseNumber(row.min_total_price) }
  }
  return { home: priceOf('home'), stopDesk: priceOf('stopdesk') }
}

/** GET /api/base/pickup-points/?delivery_type=2 : nom du stop desk actif d'une commune ; null s'il n'y en a pas. Lève. */
export async function getMaystroDeskName(auth: MaystroAuth, commune: number): Promise<string | null> {
  const raw = await maystroRequest('api/base/pickup-points/', auth, { query: { commune: String(commune), delivery_type: '2' } })
  const row = listOf(raw).find((p) =>
    isRec(p) && positiveId(p.commune) === commune && looseNumber(p.delivery_type) === 2 && p.active !== false)
  return isRec(row) ? text(row.name_lt) ?? text(row.name_ar) ?? `Stop desk ${commune}` : null
}

// ── Catalogue ────────────────────────────────────────────────────────────────

export interface MaystroCatalogProduct {
  id:   string
  name: string | null
  /** Référence propre au marchand. */
  ref:  string | null
}

/** GET /api/stock/products/ : produits dont le nom contient `keyword`. Lève. */
export async function searchMaystroProducts(auth: MaystroAuth, keyword: string): Promise<MaystroCatalogProduct[]> {
  const raw = await maystroRequest('api/stock/products/', auth, {
    query: { logistical_description: keyword, page_size: '20' },
  })
  return listOf(isRec(raw) ? raw.results : null).flatMap((p) =>
    isRec(p) && isMaystroId(p.id) && p.deleted !== true
      ? [{ id: p.id, name: text(p.logistical_description), ref: text(p.product_id) }]
      : [])
}

// ── Création ─────────────────────────────────────────────────────────────────

/** Produit d'une création : identifiant du catalogue, ou `''` et un nom (le produit y est alors créé). */
export interface MaystroItemInput {
  product:      string
  description?: string
  quantity:     number
  /** Échange : true = repris au client, false = livré. */
  is_exchange?: boolean
}

interface BaseOrderBody {
  external_id:      string
  customer_name:    string
  customer_phone:   string
  customer_phone2?: string
  destination_text: string
  commune:          number
  /** 1 : domicile ; 2 : stop desk. */
  delivery_type:    1 | 2
  express:          false
  note_to_driver:   string
  details:          MaystroItemInput[]
}

/** `total_price` : tout ce que le client paie, livraison comprise. */
export type MaystroOrderBody    = BaseOrderBody & { total_price: number }
/** `product_price` : ce que le client paie. */
export type MaystroExchangeBody = BaseOrderBody & { old_order: string; product_price: number; is_exchange: true }
/** `product_price` : ce que le livreur rend au client, pris sur le solde Maystro. */
export type MaystroRefundBody   = BaseOrderBody & { old_order: string; product_price: number; is_refund: true }

export interface MaystroCreated {
  id:        string
  displayId: string
  /** Statut de départ ; null s'il n'est pas donné. */
  status:    number | null
  /** Tarif de livraison, en DA ; null s'il n'est pas donné. */
  fee:       number | null
}

/**
 * Réponse d'une création. `success: false` : refus certain. Sans identifiant ni
 * n° de suivi lisibles (dont `{detail, code: 60}`, rendu avec un statut 201) :
 * issue inconnue, la commande existe peut-être.
 */
function createdFrom(raw: unknown, auth: MaystroAuth): MaystroCreated {
  const row = Array.isArray(raw) ? raw[0] : raw
  if (isRec(row) && row.success === false) {
    const errors = collectErrors(row.errors)
    throw new MaystroError('unexpected', 201, cleanDetail(errors.map((e) => e.detail), auth), errors, true)
  }
  const displayId = isRec(row) ? text(row.tracking) ?? text(row.display_id) : null
  if (!isRec(row) || !isMaystroId(row.id) || !displayId || displayId.length > 64) {
    throw withDiagnostic(new MaystroError('unexpected', 201), isRec(row) && text(row.detail) ? { message: row.detail } : raw, [auth.apiKey])
  }
  return { id: row.id, displayId, status: looseNumber(row.status), fee: looseNumber(row.delivery_price) ?? looseNumber(row.price) }
}

/** POST /api/orders/ : une livraison. Lève. */
export async function createMaystroOrder(auth: MaystroAuth, body: MaystroOrderBody): Promise<MaystroCreated> {
  return createdFrom(await maystroRequest('api/orders/', auth, { method: 'POST', body: { ...body } }), auth)
}

/** POST /api/create-exchange/ : un échange, sur une commande livrée. Lève. */
export async function createMaystroExchange(auth: MaystroAuth, body: MaystroExchangeBody): Promise<MaystroCreated> {
  return createdFrom(await maystroRequest('api/create-exchange/', auth, { method: 'POST', body: { ...body } }), auth)
}

/** POST /api/refunds/ : le livreur récupère le produit et rend l'argent. Lève. */
export async function createMaystroRefund(auth: MaystroAuth, body: MaystroRefundBody): Promise<MaystroCreated> {
  return createdFrom(await maystroRequest('api/refunds/', auth, { method: 'POST', body: { ...body } }), auth)
}
