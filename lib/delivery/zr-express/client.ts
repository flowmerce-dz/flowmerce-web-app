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
import { DeliveryProviderError, type DeliveryErrorCode } from '@/lib/delivery/errors'
import type { CatalogProduct } from '@/lib/delivery/types'

const BASE_URL    = 'https://api.zrexpress.app'
const API_VERSION = 1
const TIMEOUT_MS  = 10_000

/** Codes d'erreur ZR : ceux, communs, de lib/delivery/errors. */
export type ZrErrorCode = DeliveryErrorCode

export class ZrExpressError extends DeliveryProviderError {
  constructor(
    code: ZrErrorCode,
    status?: number,
    /**
     * Motif d'un refus (400, 409, 422) tel que ZR le décrit : titre, détail,
     * champs en erreur. Lu seulement si l'appelant le demande
     * (`readErrorDetail`), nettoyé de la clé et tronqué. Affichable au
     * marchand, jamais journalisé (il peut citer une valeur envoyée).
     */
    detail?: string,
  ) {
    super(code, `ZR Express : ${code}${status ? ` (HTTP ${status})` : ''}`, status, detail)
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
  /** Lire le motif d'un refus 400 / 409 / 422 (voir `ZrExpressError.detail`). */
  readErrorDetail?: boolean
  /** Réponse sans corps acceptée (204, DELETE) : le schéma reçoit `null`. */
  allowEmpty?: boolean
}

const DETAIL_STATUSES = new Set([400, 409, 422])
const DETAIL_MAX      = 400

/** Champs lus sur une erreur d'un tableau `errors`, dans l'ordre de préférence. */
const ERROR_FIELD_KEYS   = ['code', 'propertyName', 'field', 'name'] as const
const ERROR_MESSAGE_KEYS = ['description', 'message', 'errorMessage', 'detail'] as const

/**
 * Un élément d'un tableau `errors` : la chaîne telle quelle, ou « champ :
 * message » pour un objet. Objet sans champ connu : les NOMS de ses clés
 * seulement, ses valeurs pouvant contenir des données client. `null` : rien
 * d'affichable (jamais l'index de l'élément).
 */
function errorItemText(item: unknown): string | null {
  if (typeof item === 'string') return item.trim() || null
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const o = item as Record<string, unknown>
  const firstText = (keys: readonly string[]) =>
    keys.map((k) => o[k]).find((v): v is string => typeof v === 'string' && v.trim() !== '')?.trim()
  const known = [firstText(ERROR_FIELD_KEYS), firstText(ERROR_MESSAGE_KEYS)].filter((v) => v !== undefined)
  return known.join(' : ') || Object.keys(o).join(', ') || null
}

/**
 * Motif lisible d'un refus ZR (ProblemDetails : title, detail, errors).
 * `errors` : tableau (`errorItemText`) ou `{ champ: ["message"] }`. Toute
 * occurrence de la clé est retirée ; jamais plus de DETAIL_MAX caractères.
 */
async function readRefusalDetail(res: Response, secretKey: string): Promise<string | undefined> {
  let text: string
  try {
    text = (await res.text()).slice(0, 8_000)
  } catch {
    return undefined
  }
  const parts: string[] = []
  try {
    const body = JSON.parse(text) as Record<string, unknown>
    for (const key of ['title', 'detail', 'message']) {
      if (typeof body[key] === 'string' && body[key]) parts.push(String(body[key]))
    }
    const errors = body.errors
    if (Array.isArray(errors)) {
      parts.push(...errors.map(errorItemText).filter((t) => t !== null))
    } else if (errors && typeof errors === 'object') {
      for (const [field, msgs] of Object.entries(errors as Record<string, unknown>)) {
        const list = Array.isArray(msgs) ? msgs.filter((m) => typeof m === 'string') : typeof msgs === 'string' ? [msgs] : []
        parts.push(list.length ? `${field} : ${list.join(' ')}` : field)
      }
    }
  } catch {
    if (text.trim()) parts.push(text.trim())
  }
  let detail = [...new Set(parts)].join(' · ').replace(/\s+/g, ' ').trim()
  if (secretKey) detail = detail.split(secretKey).join('••••')
  if (!detail) return undefined
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail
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
    // Motif d'un refus de validation, si l'appelant le demande : utile au
    // marchand (« champ manquant »). Sinon corps non lu : il pourrait refléter
    // les en-têtes envoyés.
    if (options.readErrorDetail && DETAIL_STATUSES.has(res.status)) {
      const detail = await readRefusalDetail(res, auth.secretKey)
      throw new ZrExpressError(mapStatus(res.status), res.status, detail)
    }
    await res.body?.cancel().catch(() => {})
    throw new ZrExpressError(mapStatus(res.status), res.status)
  }

  let json: unknown
  try {
    if (options.allowEmpty) {
      const text = res.status === 204 ? '' : await res.text()
      json = text.trim() === '' ? null : JSON.parse(text)
    } else {
      json = await res.json()
    }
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
export const isOutboundParcel = (p: ZrParcelSummary) => p.type === 'standard' && p.isReturn === false

/**
 * Colis portant EXACTEMENT cet `externalId` (première page) : POST
 * /parcels/search. `complete` : faux s'il reste des résultats non lus.
 * Lève un `ZrExpressError`.
 */
export async function searchParcelsByExternalId(
  auth:       Required<ZrAuth>,
  externalId: string,
  options:    { signal?: AbortSignal } = {},
): Promise<{ items: ZrParcelSummary[]; totalCount: number; complete: boolean }> {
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
  return {
    items:      res.items.filter((p) => p.externalId === externalId),
    totalCount: res.totalCount,
    complete:   res.totalCount <= res.items.length,
  }
}

/**
 * Cherche l'envoi normal d'une commande : POST /parcels/search sur `externalId`.
 * Les colis retour et les autres types sont ignorés. Lève un `ZrExpressError`.
 */
export async function findParcelByExternalId(
  auth:       Required<ZrAuth>,
  externalId: string,
  options:    { signal?: AbortSignal } = {},
): Promise<FindParcelResult> {
  const res = await searchParcelsByExternalId(auth, externalId, options)
  const outbound = res.items.filter(isOutboundParcel)

  // Plus d'une page de résultats : des colis non lus pourraient être d'autres
  // envois de la même commande. Aucun n'est retenu.
  if (outbound.length > 1 || !res.complete) {
    return { status: 'ambiguous', count: Math.max(outbound.length, res.totalCount) }
  }
  if (outbound.length === 0) return { status: 'not_found' }
  return { status: 'found', parcel: outbound[0] }
}

/**
 * Colis de CE compte portant ce n° de suivi (portail de retour sans compte) :
 * POST /parcels/search sur `trackingNumber`. Filtre vérifié contre l'API réelle
 * (déc. 2026) : `eq` exact, insensible à la casse ; n° inconnu : liste vide.
 * Revérifié ici, sans tenir compte de la casse. Lève un `ZrExpressError`.
 */
export async function searchParcelsByTrackingNumber(
  auth:     Required<ZrAuth>,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<ZrParcelSummary[]> {
  const res = await zrRequest('/parcels/search', auth, ParcelSearchSchema, {
    method: 'POST',
    body: {
      advancedFilter: { field: 'trackingNumber', operator: 'eq', value: tracking },
      pageSize:       SEARCH_PAGE_SIZE,
      pageNumber:     1,
    },
    signal: options.signal,
  })
  const wanted = tracking.toLowerCase()
  return res.items.filter((p) => p.trackingNumber?.toLowerCase() === wanted)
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

// ── Colis : détail pour une opération logistique ────────────────────────────
//
// Lecture plus large que `getParcel` : un échange, un remboursement ou un
// renvoi reprend le client, l'adresse, le hub, le type de livraison et les
// produits du colis d'origine. Ces données ne font que transiter vers ZR :
// elles ne sont ni conservées, ni journalisées, ni envoyées au navigateur.

/** Nombre tel que ZR l'envoie (nombre, ou chaîne numérique) ; sinon null. */
const looseNumber = z.unknown().transform((v): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
})

const nullableBoolean = z.boolean().nullish().transform((v) => v ?? null)

const PhoneSchema = z
  .object({ number1: nullableString, number2: nullableString, number3: nullableString })
  .nullish()
  .transform((v) => v ?? null)

const DimensionsSchema = z
  .object({ length: looseNumber, width: looseNumber, height: looseNumber })
  .nullish()
  .transform((v) => v ?? null)

const OperationProductSchema = z.object({
  productId:   nullableString,
  productName: nullableString,
  productSku:  nullableString,
  quantity:    looseNumber,
  unitPrice:   looseNumber,
  stockType:   nullableString,
  weight:      looseNumber,
  dimensions:  DimensionsSchema,
  // Certaines réponses portent les dimensions à plat.
  length:      looseNumber,
  width:       looseNumber,
  height:      looseNumber,
})

/** Poids d'un colis : `weight.weight` ou `weight` numérique. */
const WeightSchema = z.unknown().transform((v): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null
  if (v && typeof v === 'object' && 'weight' in v) {
    const w = (v as { weight: unknown }).weight
    const n = typeof w === 'number' ? w : typeof w === 'string' ? Number(w) : NaN
    return Number.isFinite(n) && n > 0 ? n : null
  }
  return null
})

const OperationParcelSchema = z.object({
  id:             z.string().min(1),
  trackingNumber: nullableString,
  externalId:     nullableString,
  canBeReturned:  nullableBoolean,
  returnPrice:    looseNumber,
  deliveryPrice:  looseNumber,
  deliveryType:   nullableString,
  hubId:          nullableString,
  weight:         WeightSchema,
  customer: z
    .object({
      customerId: nullableString,
      name:       nullableString,
      phone:      PhoneSchema,
    })
    .nullish()
    .transform((v) => v ?? null),
  deliveryAddress: z
    .object({
      cityTerritoryId:     nullableString,
      districtTerritoryId: nullableString,
      street:              nullableString,
      postalCode:          nullableString,
      hubId:               nullableString,
      coordinates: z
        .object({ lat: looseNumber, lng: looseNumber })
        .nullish()
        .transform((v) => v ?? null),
    })
    .nullish()
    .transform((v) => v ?? null),
  orderedProducts: z.array(OperationProductSchema).nullish().transform((v) => v ?? []),
})

export type ZrOperationParcel  = z.infer<typeof OperationParcelSchema>
export type ZrOperationProduct = z.infer<typeof OperationProductSchema>

/** Colis d'origine d'une opération : GET /parcels/{id}. Lève un `ZrExpressError`. */
export async function getParcelForOperation(
  auth:     Required<ZrAuth>,
  parcelId: string,
): Promise<ZrOperationParcel> {
  return zrRequest(`/parcels/${encodeURIComponent(parcelId)}`, auth, OperationParcelSchema)
}

// ── Création : échange, remboursement, colis standard ───────────────────────

/** Résultat commun des trois créations. */
export interface ZrCreatedParcel {
  parcelId:       string
  trackingNumber: string | null
}

export interface ZrOperationResult {
  /** Colis qui part vers le client (échange, renvoi). */
  newParcel:     ZrCreatedParcel | null
  /** Colis qui revient (échange, remboursement). */
  returnParcel:  ZrCreatedParcel | null
  deliveryPrice: number | null
  returnPrice:   number | null
}

const ExchangeResponseSchema = z.object({
  newParcelId:                z.string().min(1),
  returnParcelId:             nullableString,
  newParcelTrackingNumber:    nullableString,
  returnParcelTrackingNumber: nullableString,
  deliveryPrice:              looseNumber,
  returnPrice:                looseNumber,
})

/** POST /parcels/exchange. Lève un `ZrExpressError` (motif lu sur un 400). */
export async function createExchange(auth: Required<ZrAuth>, body: unknown): Promise<ZrOperationResult> {
  const res = await zrRequest('/parcels/exchange', auth, ExchangeResponseSchema, {
    method: 'POST', body, readErrorDetail: true,
  })
  return {
    newParcel:     { parcelId: res.newParcelId, trackingNumber: res.newParcelTrackingNumber },
    returnParcel:  res.returnParcelId
      ? { parcelId: res.returnParcelId, trackingNumber: res.returnParcelTrackingNumber }
      : null,
    deliveryPrice: res.deliveryPrice,
    returnPrice:   res.returnPrice,
  }
}

/** Premier champ chaîne non vide parmi `keys`. */
function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return null
}

/** Premier champ numérique parmi `keys` (nombre ou chaîne numérique). */
function pickNumber(obj: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const k of keys) {
    const parsed = looseNumber.safeParse(obj[k])
    if (parsed.success && parsed.data !== null) return parsed.data
  }
  return null
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Réponse de POST /parcels/refund, lue défensivement (forme non vérifiée) :
 * l'objet lui-même, ou un objet imbriqué sous `parcel`, `data` ou `result`.
 * Identifiant : `returnParcelId`, `id`, `parcelId`, puis `newParcelId` ; n° de
 * suivi : le champ correspondant. Exportée pour les tests.
 */
export function readRefundResponse(json: unknown): ZrOperationResult {
  const candidates = [json, ...(isRecord(json) ? [json.parcel, json.data, json.result] : [])].filter(isRecord)
  for (const obj of candidates) {
    const pairs: [string, string][] = [
      ['returnParcelId', 'returnParcelTrackingNumber'],
      ['id', 'trackingNumber'],
      ['parcelId', 'trackingNumber'],
      ['newParcelId', 'newParcelTrackingNumber'],
    ]
    for (const [idKey, trackingKey] of pairs) {
      const parcelId = pickString(obj, [idKey])
      if (!parcelId) continue
      return {
        newParcel:     null,
        returnParcel:  { parcelId, trackingNumber: pickString(obj, [trackingKey, 'trackingNumber']) },
        deliveryPrice: pickNumber(obj, ['deliveryPrice']),
        returnPrice:   pickNumber(obj, ['returnPrice']),
      }
    }
  }
  const root = isRecord(json) ? json : {}
  return {
    newParcel:     null,
    returnParcel:  null,
    deliveryPrice: pickNumber(root, ['deliveryPrice']),
    returnPrice:   pickNumber(root, ['returnPrice']),
  }
}

/** POST /parcels/refund. Lève un `ZrExpressError` (motif lu sur un 400). */
export async function createRefund(auth: Required<ZrAuth>, body: unknown): Promise<ZrOperationResult> {
  const json = await zrRequest('/parcels/refund', auth, z.unknown(), {
    method: 'POST', body, readErrorDetail: true, allowEmpty: true,
  })
  return readRefundResponse(json)
}

const CreateParcelResponseSchema = z.object({
  id:             z.string().min(1),
  trackingNumber: nullableString,
  deliveryPrice:  looseNumber,
  returnPrice:    looseNumber,
})

/** POST /parcels (renvoi après réparation). Lève un `ZrExpressError` (motif lu sur un 400). */
export async function createParcel(auth: Required<ZrAuth>, body: unknown): Promise<ZrOperationResult> {
  const res = await zrRequest('/parcels', auth, CreateParcelResponseSchema, {
    method: 'POST', body, readErrorDetail: true,
  })
  return {
    newParcel:     { parcelId: res.id, trackingNumber: res.trackingNumber },
    returnParcel:  null,
    deliveryPrice: res.deliveryPrice,
    returnPrice:   res.returnPrice,
  }
}

// ── Catalogue ────────────────────────────────────────────────────────────────

/** Produit du catalogue ZR : la forme commune de lib/delivery/types. */
export type ZrCatalogProduct = CatalogProduct

/**
 * Items de POST /products/search, lus défensivement (forme non vérifiée) :
 * tableau racine, ou sous `items`, `data`, `results` ou `products`. Un item
 * sans identifiant est écarté. Exportée pour les tests.
 */
export function readProductSearch(json: unknown): ZrCatalogProduct[] {
  const list = Array.isArray(json)
    ? json
    : isRecord(json)
      ? [json.items, json.data, json.results, json.products].find(Array.isArray) ?? []
      : []
  const out: ZrCatalogProduct[] = []
  for (const item of list as unknown[]) {
    if (!isRecord(item)) continue
    const productId = pickString(item, ['id', 'productId'])
    if (!productId) continue
    const dims = isRecord(item.dimensions) ? item.dimensions : item
    out.push({
      productId,
      name:   pickString(item, ['name', 'productName', 'title']),
      sku:    pickString(item, ['sku', 'productSku', 'reference']),
      price:  pickNumber(item, ['price', 'unitPrice', 'sellingPrice', 'salePrice']),
      length: pickNumber(dims, ['length']),
      width:  pickNumber(dims, ['width']),
      height: pickNumber(dims, ['height']),
      weight: pickNumber(item, ['weight']),
    })
  }
  return out
}

/** POST /products/search. Lève un `ZrExpressError`. */
export async function searchProducts(
  auth:    Required<ZrAuth>,
  keyword: string,
): Promise<ZrCatalogProduct[]> {
  const json = await zrRequest('/products/search', auth, z.unknown(), {
    method: 'POST',
    body:   { keyword, pageSize: 20, pageNumber: 1 },
  })
  return readProductSearch(json)
}

// ── Tarif de livraison ───────────────────────────────────────────────────────

const HOME_KEYS   = ['homeDeliveryPrice', 'homePrice', 'home', 'deliveryPrice', 'price', 'amount'] as const
const PICKUP_KEYS = [
  'pickupPointPrice', 'pickupPointDeliveryPrice', 'stopDeskPrice', 'stopDeskDeliveryPrice',
  'pickupPoint', 'stopDesk', 'deliveryPrice', 'price', 'amount',
] as const

/**
 * Tarif de GET /delivery-pricing/rates/{territoire}, lu défensivement (forme
 * non vérifiée) : nombre racine ; objet avec un champ de prix par type de
 * livraison ; tableau (ou `rates`, `items`, `data`) dont on retient l'entrée
 * du type demandé, à défaut la seule entrée. Null si rien de sûr.
 * Exportée pour les tests.
 */
export function readDeliveryRate(json: unknown, deliveryType: string | null): number | null {
  const pickup = deliveryType === 'pickup-point'
  const keys   = pickup ? PICKUP_KEYS : HOME_KEYS
  const valid  = (n: number | null) => (n !== null && n >= 0 ? n : null)

  if (typeof json === 'number' || typeof json === 'string') {
    const parsed = looseNumber.safeParse(json)
    return parsed.success ? valid(parsed.data) : null
  }
  const list = Array.isArray(json)
    ? json
    : isRecord(json)
      ? [json.rates, json.items, json.data].find(Array.isArray)
      : undefined
  if (list) {
    const entries = list.filter(isRecord)
    const typed   = entries.find((e) => {
      const t = pickString(e, ['deliveryType', 'type'])
      return t !== null && t.toLowerCase() === (pickup ? 'pickup-point' : 'home')
    })
    const entry = typed ?? (entries.length === 1 ? entries[0] : undefined)
    return entry ? valid(pickNumber(entry, keys)) : null
  }
  if (isRecord(json)) {
    const nested = isRecord(json.data) ? json.data : isRecord(json.rate) ? json.rate : null
    return valid(pickNumber(json, keys) ?? (nested ? pickNumber(nested, keys) : null))
  }
  return null
}

/** Tarif estimé vers ce territoire, ou null. Lève un `ZrExpressError`. */
export async function getDeliveryRate(
  auth:          Required<ZrAuth>,
  toTerritoryId: string,
  deliveryType:  string | null,
): Promise<number | null> {
  const json = await zrRequest(
    `/delivery-pricing/rates/${encodeURIComponent(toTerritoryId)}`,
    auth,
    z.unknown(),
  )
  return readDeliveryRate(json, deliveryType)
}

// ── Webhooks (Svix) ──────────────────────────────────────────────────────────

export const ZR_WEBHOOK_EVENT_TYPES = ['parcel.state.updated', 'parcel.isReturn.updated'] as const

export interface CreateWebhookEndpointInput {
  url:         string
  description: string
  eventTypes:  readonly string[]
  headers:     Record<string, string>
}

/** Identifiant d'endpoint : `id`, `endpointId` ou `uid`, à la racine ou sous `data`. */
export function readEndpointId(json: unknown): string | null {
  for (const obj of [json, isRecord(json) ? json.data : null]) {
    if (isRecord(obj)) {
      const id = pickString(obj, ['id', 'endpointId', 'uid'])
      if (id) return id
    }
  }
  return null
}

/** POST /webhooks/endpoints → identifiant de l'endpoint. Lève un `ZrExpressError`. */
export async function createWebhookEndpoint(
  auth:  Required<ZrAuth>,
  input: CreateWebhookEndpointInput,
): Promise<string> {
  const json = await zrRequest('/webhooks/endpoints', auth, z.unknown(), {
    method: 'POST',
    body:   { ...input, eventTypes: [...input.eventTypes] },
    readErrorDetail: true,
  })
  const id = readEndpointId(json)
  if (!id) throw new ZrExpressError('unexpected', 200)
  return id
}

const WHSEC_RE = /^whsec_[A-Za-z0-9+/=_-]{16,}$/

/**
 * Secret de signature, lu défensivement (forme non vérifiée) : chaîne racine,
 * ou champ `key`, `secret` ou `signingSecret`, à la racine ou sous `data`.
 * Seul un secret `whsec_…` est accepté.
 */
export function readWebhookSecret(json: unknown): string | null {
  const candidates: unknown[] = [json]
  for (const obj of [json, isRecord(json) ? json.data : null]) {
    if (isRecord(obj)) candidates.push(obj.key, obj.secret, obj.signingSecret)
  }
  for (const c of candidates) {
    if (typeof c === 'string' && WHSEC_RE.test(c.trim())) return c.trim()
  }
  return null
}

/** GET /webhooks/endpoints/{id}/secret → `whsec_…`. Lève un `ZrExpressError`. */
export async function getWebhookSecret(auth: Required<ZrAuth>, endpointId: string): Promise<string> {
  const json = await zrRequest(
    `/webhooks/endpoints/${encodeURIComponent(endpointId)}/secret`,
    auth,
    z.unknown(),
  )
  const secret = readWebhookSecret(json)
  if (!secret) throw new ZrExpressError('unexpected', 200)
  return secret
}

/** DELETE /webhooks/endpoints/{id}. Un 404 vaut succès (déjà supprimé). Lève un `ZrExpressError`. */
export async function deleteWebhookEndpoint(auth: Required<ZrAuth>, endpointId: string): Promise<void> {
  try {
    await zrRequest(`/webhooks/endpoints/${encodeURIComponent(endpointId)}`, auth, z.unknown(), {
      method: 'DELETE', allowEmpty: true,
    })
  } catch (err) {
    if (err instanceof ZrExpressError && err.status === 404) return
    throw err
  }
}
