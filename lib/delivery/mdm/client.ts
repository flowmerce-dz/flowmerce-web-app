// lib/delivery/mdm/client.ts — Flowmerce
//
// Client HTTP de l'API MDM Express (docs/livraison/mdm-api.md). STRICTEMENT
// SERVEUR : il manipule la clé API du marchand.
//
// Base FIXE : https://api.mdm.express (jamais saisie, jamais lue des
// identifiants). Authentification : en-tête `x-api-key`. Le compte est
// rattaché à UNE boutique (`storeId`, `STR-…`) choisie à la connexion : tout
// colis lu est contrôlé contre elle (lib/delivery/mdm/shipments.ts).
//
// Erreurs (spec officielle) : `{ "error": { "code", "message", "payload?" } }`.
//   · 401 : clé refusée ;
//   · 403 `AUTH.AUTHORIZATION.NOT_ENOUGH_PERMISSIONS` : clé valide, permission
//     manquante. Ce n'est PAS une clé refusée : l'intégration n'est pas
//     passée « à reconnecter », le refus est certain (rien n'est créé) ;
//   · autre 403 : traité comme une clé refusée ;
//   · 404 : ressource absente (colis inconnu de ce compte) ;
//   · 429 : quota (limite NON DOCUMENTÉE). Le compte est bloqué
//     `Retry-After` secondes, 60 s à défaut ;
//   · 5xx, réseau : injoignable ; délai : 30 s.
//
// Quota propre : 60 requêtes par minute et par compte, valeur PRUDENTE
// retenue faute de limite documentée (limiteur partagé avec Ecotrack, même
// logique, compteur en mémoire).
//
// Sécurité : la clé ne figure ni dans un journal, ni dans une URL, ni dans un
// message ; elle est retirée du motif d'un refus. Aucun corps de réponse
// n'est journalisé (diagnostic `withDiagnostic` : code et message nettoyés).

import { createHash } from 'node:crypto'
import { DeliveryProviderError, UNREADABLE_BODY, withDiagnostic, type DeliveryErrorCode } from '@/lib/delivery/errors'
import { createEcotrackLimiter, EcotrackQuotaError } from '@/lib/delivery/ecotrack/rate-limit'

export const MDM_API_BASE = 'https://api.mdm.express'
export const MDM_CARRIER = 'MDM Express'
/** Pays des boutiques acceptées : Algérie (`DZA`). */
export const MDM_COUNTRY = 'DZA'
/** Code d'une permission manquante (403). */
export const MDM_PERMISSION_CODE = 'AUTH.AUTHORIZATION.NOT_ENOUGH_PERMISSIONS'
const TIMEOUT_MS = 30_000
/** Limite non documentée : 60 requêtes par minute, retenue par prudence. */
export const MDM_RATE_LIMITS = [{ count: 60, windowMs: 60_000 }] as const
const DEFAULT_BLOCK_MS = 60_000

export class MdmError extends DeliveryProviderError {
  readonly carrier = MDM_CARRIER
  constructor(
    code: DeliveryErrorCode,
    status?: number,
    detail?: string,
    /** `error.code` de la réponse MDM, s'il est donné. */
    readonly apiCode?: string,
    /** Refus explicite : rien n'a été créé. */
    refused = false,
  ) {
    super(code, `MDM : ${code}${status ? ` (HTTP ${status})` : ''}${apiCode ? ` [${apiCode}]` : ''}`, status, detail, refused)
    this.name = 'MdmError'
  }

  /** 403 « permission manquante » : la clé est valide mais limitée. */
  get permissionMissing(): boolean {
    return this.status === 403 && this.apiCode === MDM_PERMISSION_CODE
  }

  /** 404 : ressource absente de ce compte. */
  get notFound(): boolean {
    return this.status === 404
  }
}

/** Accès d'un marchand. */
export interface MdmAuth {
  apiKey:  string
  storeId: string
}

// ── Limiteur ─────────────────────────────────────────────────────────────────

let limiter = createEcotrackLimiter(MDM_RATE_LIMITS)

/** Tests : repart d'un limiteur vierge. */
export function resetMdmLimiter(): void {
  limiter = createEcotrackLimiter(MDM_RATE_LIMITS)
}

/** Clé d'un compte : empreinte de la clé API (jamais la clé). */
function accountKey(apiKey: string): string {
  return `mdm|${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`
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

/** `error.code` et `error.message` d'une réponse en erreur. */
function apiErrorOf(json: unknown): { code?: string; message?: string } {
  const e = isRec(json) && isRec(json.error) ? json.error : null
  if (!e) return {}
  return {
    code:    typeof e.code === 'string' && /^[A-Z0-9_.]{2,120}$/i.test(e.code.trim()) ? e.code.trim() : undefined,
    message: typeof e.message === 'string' ? e.message : undefined,
  }
}

/** Motif lisible d'un refus (`error.message`), sans la clé, tronqué. Jamais journalisé. */
export function mdmRefusalDetail(raw: unknown, apiKey: string): string | undefined {
  let detail = (apiErrorOf(raw).message ?? '').replace(/\s+/g, ' ').trim()
  if (apiKey) detail = detail.split(apiKey).join('••••')
  if (!detail) return undefined
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail
}

function mapStatus(status: number, apiCode: string | undefined): DeliveryErrorCode {
  if (status === 401) return 'unauthorized'
  // Permission manquante : clé valide, refus certain (jamais « à reconnecter »).
  if (status === 403) return apiCode === MDM_PERMISSION_CODE ? 'unexpected' : 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/** Diagnostic d'une erreur (journal seulement) : `error.message` nettoyé. */
function diagnosticBody(json: unknown): unknown {
  const e = apiErrorOf(json)
  return e.message ? { message: e.message } : json === null ? UNREADABLE_BODY : {}
}

/** Appel à l'API MDM. `path` : absolu sous /api/. Lève toujours un `MdmError`. */
export async function mdmRequest(path: string, auth: MdmAuth, options: RequestOptions = {}): Promise<unknown> {
  const url = new URL(path, MDM_API_BASE)
  if (url.origin !== new URL(MDM_API_BASE).origin || !url.pathname.startsWith('/api/')) {
    throw new MdmError('unexpected')
  }
  for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v)
  const headers: Record<string, string> = { Accept: 'application/json', 'x-api-key': auth.apiKey }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  const account = accountKey(auth.apiKey)
  try {
    await limiter.acquire(account, { signal: options.signal })
  } catch (err) {
    throw new MdmError(err instanceof EcotrackQuotaError ? 'rate_limited' : 'timeout')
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
    throw new MdmError(signal.aborted ? 'timeout' : 'unreachable')
  }

  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after'))
    limiter.block(account, Number.isFinite(retry) && retry > 0 ? retry * 1000 : DEFAULT_BLOCK_MS)
    await res.body?.cancel().catch(() => {})
    throw new MdmError('rate_limited', 429)
  }

  let json: unknown = null
  let readable = true
  try {
    const text = (await res.text()).slice(0, 4_000_000)
    json = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    readable = false
  }

  const secrets = [auth.apiKey]
  if (!res.ok) {
    const { code: apiCode } = readable ? apiErrorOf(json) : {}
    const code = mapStatus(res.status, apiCode)
    const refusal = res.status >= 400 && res.status < 500 && res.status !== 401
    const detail = refusal && readable ? mdmRefusalDetail(json, auth.apiKey) : undefined
    throw withDiagnostic(
      new MdmError(code, res.status, detail, apiCode, refusal),
      readable ? diagnosticBody(json) : UNREADABLE_BODY,
      secrets,
    )
  }
  if (!readable || json === null) {
    throw withDiagnostic(new MdmError('unexpected', res.status), UNREADABLE_BODY, secrets)
  }
  return json
}

// ── Valeurs souples ──────────────────────────────────────────────────────────

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null
const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)

/**
 * Date MDM (`date-time` de la spec, ISO 8601). Fuseau explicite respecté ;
 * sans fuseau : UTC (sortie habituelle de l'API, non confirmée). Illisible : null.
 */
export function parseMdmDate(raw: unknown): Date | null {
  const v = typeof raw === 'string' ? raw.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(v)) return null
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/.test(v) ? v : `${v}Z`
  const d = new Date(withZone)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Identifiant MDM utilisable dans un chemin (`DLV-…`, `REF-…`, `STR-…`, `PRD-…`). */
export function cleanMdmId(raw: string | null | undefined): string | null {
  const v = raw?.trim()
  if (!v || v.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)) return null
  return v
}

// ── Colis (GET /api/v2/shipping/parcels/{trackingId}) ────────────────────────

export interface MdmHistoryItem {
  status: string
  /** `date` de l'entrée, à défaut `createdAt` ; null si illisible. */
  at:     Date | null
}

export interface MdmParcelProduct {
  /** ID MDM (`PRD-…`) : PAS le SKU de la boutique. */
  trackingId: string
  name:       string | null
  quantity:   number
}

/** Colis MDM, champs utilisés par Flowmerce seulement. */
export interface MdmParcel {
  trackingId:      string
  /** `delivery`, `refund`, `exchange`, `classic`… */
  type:            string | null
  status:          string | null
  archived:        boolean
  /** Boutique du colis (`store.trackingId`). */
  storeId:         string | null
  /** Société de livraison du colis ; null si non renseignée. */
  company:         string | null
  isStopDesk:      boolean | null
  stopDeskId:      string | null
  isFulfilledByUs: boolean | null
  parentParcelId:  string | null
  client: {
    firstName: string | null
    lastName:  string | null
    phone:     string | null
    phone2:    string | null
  }
  destination: {
    cityId:        string | null
    stateId:       string | null
    stateName:     string | null
    streetAddress: string | null
  }
  products:   MdmParcelProduct[]
  history:    MdmHistoryItem[]
  updatedAt:  Date | null
  statusDate: Date | null
  flags: { canExchange: boolean; canRefund: boolean }
}

/** Réponse de GET parcel → colis normalisé ; forme inattendue : null. */
export function readMdmParcel(raw: unknown): MdmParcel | null {
  if (!isRec(raw)) return null
  const trackingId = str(raw.trackingId)
  if (!trackingId) return null
  const client = isRec(raw.client) ? raw.client : {}
  const dest   = isRec(raw.destinationAddress) ? raw.destinationAddress : {}
  const store  = isRec(raw.store) ? raw.store : {}
  const flags  = isRec(raw.flags) ? raw.flags : {}
  const products = Array.isArray(raw.products)
    ? raw.products.flatMap((p): MdmParcelProduct[] => {
      if (!isRec(p)) return []
      const id = str(p.trackingId)
      const q  = num(p.quantity)
      return id ? [{ trackingId: id, name: str(p.name), quantity: q !== null && q > 0 ? q : 1 }] : []
    })
    : []
  const history = Array.isArray(raw.statusHistory)
    ? raw.statusHistory.flatMap((h): MdmHistoryItem[] => {
      if (!isRec(h)) return []
      const status = str(h.status)
      return status ? [{ status: status.toLowerCase(), at: parseMdmDate(h.date) ?? parseMdmDate(h.createdAt) }] : []
    })
    : []
  return {
    trackingId,
    type:            str(raw.type)?.toLowerCase() ?? null,
    status:          str(raw.status)?.toLowerCase() ?? null,
    archived:        raw.archived === true,
    storeId:         str(store.trackingId),
    company:         str(raw.company),
    isStopDesk:      bool(raw.isStopDesk),
    stopDeskId:      str(raw.stopDeskId),
    isFulfilledByUs: bool(raw.isFulfilledByUs),
    parentParcelId:  str(raw.parentParcelId),
    client: {
      firstName: str(client.firstName),
      lastName:  str(client.lastName),
      phone:     str(client.phone),
      phone2:    str(client.phone2),
    },
    destination: {
      cityId:        str(dest.cityId),
      stateId:       str(dest.stateId),
      stateName:     str(dest.stateName),
      streetAddress: str(dest.streetAddress),
    },
    products,
    history,
    updatedAt:  parseMdmDate(raw.updatedAt),
    statusDate: parseMdmDate(raw.statusDate),
    flags: { canExchange: flags.canExchange === true, canRefund: flags.canRefund === true },
  }
}

/** Colis par son n° de suivi. Inconnu de ce compte (404) : null. Lève sur toute autre erreur. */
export async function getMdmParcel(
  auth:       MdmAuth,
  trackingId: string,
  options:    { signal?: AbortSignal } = {},
): Promise<MdmParcel | null> {
  const id = cleanMdmId(trackingId)
  if (!id) return null
  let raw: unknown
  try {
    raw = await mdmRequest(`/api/v2/shipping/parcels/${encodeURIComponent(id)}`, auth, { signal: options.signal })
  } catch (err) {
    if (err instanceof MdmError && err.notFound) return null
    throw err
  }
  const parcel = readMdmParcel(raw)
  if (!parcel) throw new MdmError('unexpected', 200)
  return parcel
}

// ── Boutiques (POST /api/stores/search) ──────────────────────────────────────

export interface MdmStore {
  trackingId: string
  name:       string | null
  /** `country.id`, à défaut `country.code`, en majuscules. */
  country:    string | null
  status:     string | null
  disabled:   boolean
}

function readStore(raw: unknown): MdmStore | null {
  if (!isRec(raw)) return null
  const trackingId = str(raw.trackingId)
  if (!trackingId) return null
  const country = isRec(raw.country) ? raw.country : {}
  return {
    trackingId,
    name:     str(raw.name),
    country:  (str(country.id) ?? str(country.code))?.toUpperCase() ?? null,
    status:   str(raw.status),
    disabled: raw.disabled === true,
  }
}

/** Pages lues au plus pour retrouver la boutique (50 boutiques par page). */
export const MDM_STORE_PAGES = 5
const STORES_PER_PAGE = 50

/** Boutique `storeId` parmi celles du compte ; absente : null. Lève. */
export async function findMdmStore(auth: MdmAuth, storeId: string): Promise<MdmStore | null> {
  for (let page = 1; page <= MDM_STORE_PAGES; page++) {
    const raw = await mdmRequest('/api/stores/search', auth, {
      method: 'POST',
      body:   { pagination: { page, perPage: STORES_PER_PAGE } },
    })
    if (!isRec(raw) || !Array.isArray(raw.list)) throw new MdmError('unexpected', 200)
    const store = raw.list.map(readStore).find((s) => s?.trackingId === storeId)
    if (store) return store
    const pagination = isRec(raw.pagination) ? raw.pagination : {}
    if (pagination.hasMore !== true || raw.list.length === 0) return null
  }
  return null
}

// ── Bureaux (GET /api/v2/shipping/companies/offices) ─────────────────────────

export interface MdmOffice {
  id:        string
  name:      string
  stateId:   string | null
  cityName:  string | null
  enabled:   boolean
  /** Société du bureau (`company.name`) ; null si absente. */
  company:   string | null
}

export function readMdmOffices(raw: unknown): MdmOffice[] {
  if (!isRec(raw) || !Array.isArray(raw.list)) throw new MdmError('unexpected', 200)
  return raw.list.flatMap((o): MdmOffice[] => {
    if (!isRec(o)) return []
    const id = str(o.id)
    if (!id || !cleanMdmId(id)) return []
    const address = isRec(o.address) ? o.address : {}
    const company = isRec(o.company) ? o.company : {}
    return [{
      id,
      name:     str(o.name) ?? id,
      stateId:  str(address.stateId),
      cityName: str(address.cityName),
      enabled:  o.enabled === true,
      company:  str(company.name),
    }]
  })
}

/** Bureaux d'une wilaya pour cette boutique. Lève. */
export async function getMdmOffices(auth: MdmAuth, stateId: string): Promise<MdmOffice[]> {
  const raw = await mdmRequest('/api/v2/shipping/companies/offices', auth, {
    query: { countryId: MDM_COUNTRY, storeId: auth.storeId, stateId },
  })
  return readMdmOffices(raw)
}

// ── Tarifs (POST /api/v2/shipping/parcels/calculate-fees) ────────────────────

export interface MdmFeesInput {
  storeId:            string
  products:           Array<{ trackingId: string; quantity: number }>
  destinationAddress: { cityId: string; streetAddress: string }
  productsPrice:      number
  isShippingFree:     boolean
  isStopDesk:         boolean
  stopDeskId?:        string
}

/** Frais de livraison estimés (`fees.deliveryTotal`) ; illisibles : null. Calcul seulement, rien n'est créé. Lève. */
export async function calculateMdmFees(auth: MdmAuth, input: MdmFeesInput): Promise<number | null> {
  const raw = await mdmRequest('/api/v2/shipping/parcels/calculate-fees', auth, { method: 'POST', body: { ...input } })
  const fees = isRec(raw) && isRec(raw.fees) ? raw.fees : null
  const total = fees ? num(fees.deliveryTotal) : null
  return total !== null && total >= 0 ? total : null
}

// ── Créations ────────────────────────────────────────────────────────────────

/** Corps de POST …/{trackingId}/exchange (champs de la spec uniquement). */
export interface MdmExchangeBody {
  productsToSend:        Array<{ trackingId: string; quantity: number }>
  productsToCollect:     Array<{ trackingId: string; quantity: number }>
  isShippingFree:        boolean
  isFulfilledByUs:       boolean
  isStopDesk:            boolean
  stopDeskId?:           string
  amountToPayToClient:   number
  amountToPayFromClient: number
  notes:                 string
}

/** Corps de POST …/{trackingId}/refund. */
export interface MdmRefundBody {
  amountToRefund: number
  products:       Array<{ trackingId: string; quantity: number }>
  notes:          string
}

/** Corps de POST /api/v2/shipping/parcels. */
export interface MdmParcelBody {
  storeId:        string
  destination:    { cityId: string; streetAddress: string }
  client:         { firstName: string; lastName: string; phone: string; phone2?: string }
  products:       Array<{ trackingId: string; quantity: number; displayName?: string }>
  productsPrice:  number
  isShippingFree: boolean
  isStopDesk:     boolean
  stopDeskId?:    string
  notes:          string
}

const createdId = (raw: unknown, key: string): string => {
  const v = isRec(raw) ? cleanMdmId(str(raw[key])) : null
  // Réponse sans identifiant lisible : issue inconnue (le colis existe peut-être).
  if (!v) throw new MdmError('unexpected', 200)
  return v
}

/** Échange sur le colis d'origine. Renvoie `exchangeId` (retour) et `deliveryId` (nouveau colis). Lève. */
export async function createMdmExchange(auth: MdmAuth, origin: string, body: MdmExchangeBody): Promise<{ exchangeId: string; deliveryId: string }> {
  const raw = await mdmRequest(`/api/v2/shipping/parcels/${encodeURIComponent(origin)}/exchange`, auth, { method: 'POST', body: { ...body } })
  return { exchangeId: createdId(raw, 'exchangeId'), deliveryId: createdId(raw, 'deliveryId') }
}

/** Récupération du produit (refund) sur le colis d'origine. Renvoie `refundId`. Lève. */
export async function createMdmRefund(auth: MdmAuth, origin: string, body: MdmRefundBody): Promise<{ refundId: string }> {
  const raw = await mdmRequest(`/api/v2/shipping/parcels/${encodeURIComponent(origin)}/refund`, auth, { method: 'POST', body: { ...body } })
  return { refundId: createdId(raw, 'refundId') }
}

/** Nouveau colis. Renvoie son `trackingId`. Lève. */
export async function createMdmParcel(auth: MdmAuth, body: MdmParcelBody): Promise<{ trackingId: string }> {
  const raw = await mdmRequest('/api/v2/shipping/parcels', auth, { method: 'POST', body: { ...body } })
  return { trackingId: createdId(raw, 'trackingId') }
}
