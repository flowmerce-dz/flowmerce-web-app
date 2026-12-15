// lib/delivery/noest/client.ts — Flowmerce
//
// Client HTTP de l'API publique NOEST Express (docs/livraison/noest-api.md,
// doc v2.5 et test réel du 15/12/2026, section 0 prioritaire). STRICTEMENT
// SERVEUR : il manipule le token API et le GUID du marchand.
//
// Base FIXE : https://app.noest-dz.com/api/public/ (jamais saisie, jamais lue
// des identifiants). Authentification : `Authorization: Bearer <token>`.
// `user_guid` dans le corps JSON des seuls endpoints qui le demandent
// (create/order, valid/order, delete/order).
//
// Quota : 60 requêtes par minute (doc p.33), place réservée avant chaque
// appel (limiteur partagé avec Ecotrack, même logique). Délai : 30 s.
//
// Erreurs (doc §1, « Format des erreurs ») :
//   · 401 / 403 : token refusé ; 429 : quota (code non documenté, supposé) ;
//   · 422 : validation, `{message, errors}` ;
//   · ERREURS MÉTIER EN HTTP 200 : `{"success": false, "message"}` (vu au
//     test, sans code) ou code + message (doc p.7-8 : la clé du code n'est
//     pas nommée ; lue dans `code`, `error_code` ou `error`, SUPPOSÉ).
//     `success` est testé sur TOUTE réponse : un 200 n'est jamais un succès
//     s'il porte `success: false`.
//   · « Colis déja existant » (`duplicate_order`, HTTP 200) : la commande
//     existe peut-être déjà sous cette référence, sans que Flowmerce en
//     connaisse le n° de suivi : issue INCONNUE, jamais une relance libre.
//
// Sécurité : ni le token, ni le GUID ne figurent dans un journal, une URL ou
// un message d'erreur ; ils sont retirés du motif d'un refus.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { DeliveryProviderError, UNREADABLE_BODY, withDiagnostic, type DeliveryErrorCode } from '@/lib/delivery/errors'
import { createEcotrackLimiter, EcotrackQuotaError } from '@/lib/delivery/ecotrack/rate-limit'

export const NOEST_API_BASE = 'https://app.noest-dz.com/api/public/'
export const NOEST_CARRIER = 'NOEST'
const TIMEOUT_MS = 30_000
/** Lot de get/trackings/info : maximum non documenté, 50 retenu. */
export const NOEST_TRACKINGS_BATCH = 50
/** Quota documenté : 60 requêtes par minute. */
export const NOEST_RATE_LIMITS = [{ count: 60, windowMs: 60_000 }] as const
const DEFAULT_BLOCK_MS = 60_000

export class NoestError extends DeliveryProviderError {
  readonly carrier = NOEST_CARRIER
  constructor(
    code: DeliveryErrorCode,
    status?: number,
    detail?: string,
    /** Code métier NOEST d'une réponse `success: false`, s'il est donné. */
    readonly apiCode?: string,
    /** Refus explicite : rien n'a été créé. */
    refused = false,
    /** « Colis déja existant » : la commande existe peut-être déjà (issue inconnue). */
    readonly duplicate = false,
  ) {
    super(code, `NOEST : ${code}${status ? ` (HTTP ${status})` : ''}${apiCode ? ` [${apiCode}]` : ''}`, status, detail, refused)
    this.name = 'NoestError'
  }
}

/** Accès d'un marchand. */
export interface NoestAuth {
  apiToken: string
  userGuid: string
}

// ── Limiteur ─────────────────────────────────────────────────────────────────

let limiter = createEcotrackLimiter(NOEST_RATE_LIMITS)

/** Tests : repart d'un limiteur vierge. */
export function resetNoestLimiter(): void {
  limiter = createEcotrackLimiter(NOEST_RATE_LIMITS)
}

/** Clé d'un compte : empreinte du token (jamais le token). */
function accountKey(apiToken: string): string {
  return `noest|${createHash('sha256').update(apiToken).digest('hex').slice(0, 16)}`
}

// ── Requête ──────────────────────────────────────────────────────────────────

interface RequestOptions {
  method?: 'GET' | 'POST'
  body?:   Record<string, unknown>
  signal?: AbortSignal
}

const DETAIL_MAX = 400

function mapStatus(status: number): DeliveryErrorCode {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/** Motif lisible d'un refus (`message`, `errors`), sans token ni GUID, tronqué. */
export function noestRefusalDetail(raw: unknown, auth: NoestAuth): string | undefined {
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
  for (const secret of [auth.apiToken, auth.userGuid]) {
    if (secret) detail = detail.split(secret).join('••••')
  }
  if (!detail) return undefined
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

/** Code métier d'une réponse `success: false` : `code`, `error_code` ou `error` (clé SUPPOSÉE). */
function apiCodeOf(o: Record<string, unknown>): string | undefined {
  for (const k of ['code', 'error_code', 'error']) {
    const v = o[k]
    if (typeof v === 'string' && /^[a-z_]{3,64}$/i.test(v.trim())) return v.trim().toLowerCase()
  }
  return undefined
}

/** « Colis déja existant » / « Une commande avec cette référence existe déjà » (doc p.7). */
export function isNoestDuplicate(apiCode: string | undefined, message: unknown): boolean {
  if (apiCode === 'duplicate_order') return true
  const m = typeof message === 'string' ? fold(message) : ''
  return m.includes('colis deja existant') || m.includes('reference existe deja')
}

/** « Commande déjà validée » (doc p.9, `already_validated`). */
export function isNoestAlreadyValidated(err: unknown): boolean {
  if (!(err instanceof NoestError)) return false
  if (err.apiCode === 'already_validated') return true
  return !!err.detail && fold(err.detail).includes('deja validee')
}

/**
 * get/trackings/info d'un n° inconnu : HTTP 404 et message « Trackings non
 * trouvés » (doc p.26 pour le message ; statut 404 vu en production). Tout
 * autre 404 n'est PAS un colis introuvable. Casse et accents ignorés.
 */
export function isNoestTrackingsNotFound(err: unknown): boolean {
  return err instanceof NoestError
    && err.status === 404
    && !!err.detail
    && fold(err.detail).includes('trackings non trouves')
}

/** Réponse `success: false` (même en HTTP 200) ; null sinon. */
function businessError(json: unknown): { apiCode: string | undefined; message: unknown } | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const o = json as Record<string, unknown>
  if (o.success !== false && o.success !== 'false' && o.success !== 0) return null
  return { apiCode: apiCodeOf(o), message: o.message }
}

/** Appel à l'API publique NOEST. `path` : relatif à /api/public/. Lève toujours un `NoestError`. */
export async function noestRequest(path: string, auth: NoestAuth, options: RequestOptions = {}): Promise<unknown> {
  const url = new URL(path.replace(/^\/+/, ''), NOEST_API_BASE)
  if (url.origin !== new URL(NOEST_API_BASE).origin || !url.pathname.startsWith('/api/public/')) {
    throw new NoestError('unexpected')
  }
  const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${auth.apiToken}` }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  const account = accountKey(auth.apiToken)
  try {
    await limiter.acquire(account, { signal: options.signal })
  } catch (err) {
    throw new NoestError(err instanceof EcotrackQuotaError ? 'rate_limited' : 'timeout')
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
    throw new NoestError(signal.aborted ? 'timeout' : 'unreachable')
  }

  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after'))
    limiter.block(account, Number.isFinite(retry) && retry > 0 ? retry * 1000 : DEFAULT_BLOCK_MS)
    await res.body?.cancel().catch(() => {})
    throw new NoestError('rate_limited', 429)
  }

  let json: unknown = null
  let readable = true
  try {
    const text = (await res.text()).slice(0, 2_000_000)
    json = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    readable = false
  }

  // Diagnostic d'une réponse inattendue : journal seulement (`withDiagnostic`).
  const secrets = [auth.apiToken, auth.userGuid]
  const body    = readable ? json : UNREADABLE_BODY

  if (!res.ok) {
    const code = mapStatus(res.status)
    const o = json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : {}
    const detail = code === 'unexpected' && res.status >= 400 && res.status < 500 && readable
      ? noestRefusalDetail(json, auth)
      : undefined
    throw withDiagnostic(new NoestError(code, res.status, detail, apiCodeOf(o)), body, secrets)
  }
  if (!readable) throw withDiagnostic(new NoestError('unexpected', res.status), body, secrets)

  // Erreur métier en HTTP 200 : toujours testée.
  const business = businessError(json)
  if (business) {
    const detail = noestRefusalDetail({ message: business.message }, auth)
    const duplicate = isNoestDuplicate(business.apiCode, business.message)
    // Doublon : la commande existe peut-être déjà, ce n'est pas un refus certain.
    throw withDiagnostic(new NoestError('unexpected', res.status, detail, business.apiCode, !duplicate, duplicate), body, secrets)
  }
  return json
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

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)

// ── Vérification du token (GET /fees) ────────────────────────────────────────

export type VerifyTokenResult =
  | { ok: true; accountName: null }
  | { ok: false; reason: 'invalid_key' | 'rate_limited' | 'unreachable' | 'unexpected' }

/**
 * GET /fees : grille tarifaire du partenaire (`{"tarifs": {...}}`). Teste le
 * token SEULEMENT : aucun endpoint de lecture ne prend `user_guid`, le GUID
 * est vérifié au premier envoi. Ne lève jamais.
 */
export async function verifyNoestToken(auth: NoestAuth): Promise<VerifyTokenResult> {
  try {
    const raw = await noestRequest('fees', auth)
    return isRec(raw) && 'tarifs' in raw ? { ok: true, accountName: null } : { ok: false, reason: 'unexpected' }
  } catch (err) {
    if (!(err instanceof NoestError)) return { ok: false, reason: 'unexpected' }
    switch (err.code) {
      case 'unauthorized': return { ok: false, reason: 'invalid_key' }
      case 'rate_limited': return { ok: false, reason: 'rate_limited' }
      case 'timeout':
      case 'unreachable':  return { ok: false, reason: 'unreachable' }
      default:             return { ok: false, reason: 'unexpected' }
    }
  }
}

// ── Suivi (POST get/trackings/info) ──────────────────────────────────────────

/** Champs documentés de `OrderInfo` (doc p.23) utilisés par Flowmerce. */
const OrderInfoSchema = z.object({
  tracking:  nullableString,
  reference: nullableString,
  client:    nullableString,
  phone:     nullableString,
  phone_2:   nullableString,
  adresse:   nullableString,
  wilaya_id: looseNumber,
  commune:   nullableString,
  montant:   looseNumber,
  produit:   nullableString,
  type_id:   looseNumber,
  stop_desk: looseNumber,
}).passthrough()

const ActivitySchema = z.object({
  event:     nullableString,
  event_key: nullableString,
  date:      nullableString,
}).passthrough()

export interface NoestActivity {
  /** `event_key` (codes de la doc §5.1) ; null s'il manque. */
  key:   string | null
  /** Libellé (`event`). */
  label: string | null
  date:  string | null
}

export interface NoestTrackingInfo {
  tracking:  string
  reference: string | null
  client:    string | null
  phone:     string | null
  phone2:    string | null
  adresse:   string | null
  wilayaId:  number | null
  commune:   string | null
  produit:   string | null
  stopDesk:  number | null
  activity:  NoestActivity[]
}

function toActivity(v: unknown): NoestActivity[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((x) => {
    const p = ActivitySchema.safeParse(x)
    return p.success ? [{ key: p.data.event_key, label: p.data.event, date: p.data.date }] : []
  })
}

/** Entrée d'un colis : `OrderInfo` (doc p.23) et, à la racine, `activity`. */
export function toTrackingInfo(tracking: string, value: unknown): NoestTrackingInfo | null {
  if (!isRec(value)) return null
  const info = OrderInfoSchema.safeParse(isRec(value.OrderInfo) ? value.OrderInfo : value)
  if (!info.success) return null
  const o = info.data
  return {
    tracking,
    reference: o.reference,
    client:    o.client,
    phone:     o.phone,
    phone2:    o.phone_2,
    adresse:   o.adresse,
    wilayaId:  o.wilaya_id,
    commune:   o.commune,
    produit:   o.produit,
    stopDesk:  o.stop_desk,
    activity:  toActivity(value.activity),
  }
}

/**
 * Réponse de get/trackings/info : objet indexé par n° de suivi (test réel).
 * `{ "message": "Trackings non trouvés" }` (sans `success`) : aucun colis.
 * Seuls les n° demandés sont gardés.
 */
export function readTrackingsInfo(raw: unknown, requested: readonly string[]): Map<string, NoestTrackingInfo> {
  const out = new Map<string, NoestTrackingInfo>()
  if (!isRec(raw)) return out
  for (const t of new Set(requested)) {
    const info = t in raw ? toTrackingInfo(t, raw[t]) : null
    if (info) out.set(t, info)
  }
  return out
}

/** POST get/trackings/info : `NOEST_TRACKINGS_BATCH` colis au plus. Colis inconnu : absent de la Map. Lève. */
export async function getTrackingsInfo(
  auth:      NoestAuth,
  trackings: readonly string[],
  options:   { signal?: AbortSignal } = {},
): Promise<Map<string, NoestTrackingInfo>> {
  if (trackings.length === 0) return new Map()
  if (trackings.length > NOEST_TRACKINGS_BATCH) throw new NoestError('unexpected')
  const raw = await noestRequest('get/trackings/info', auth, {
    method: 'POST',
    body:   { trackings: [...trackings] },
    signal: options.signal,
  })
  return readTrackingsInfo(raw, trackings)
}

// ── Bureaux (GET /desks), mis en cache ───────────────────────────────────────

export interface NoestDesk {
  /** Champ `code` (`1A`) : valeur à envoyer dans `station_code`, JAMAIS la clé (`01A`). */
  code:    string
  name:    string
  commune: string | null
  /** Wilaya du bureau, lue dans son code (`16A` → 16) ; null si illisible. */
  wilayaId: number | null
}

/** Wilaya d'un code de bureau : chiffres de tête (`1A` → 1, `16B` → 16). */
export function deskWilaya(code: string): number | null {
  const m = code.trim().match(/^(\d{1,2})[A-Z]$/i)
  if (!m) return null
  const n = Number(m[1])
  return n >= 1 && n <= 58 ? n : null
}

/** GET /desks : objet indexé par `01A`… ; seul le champ `code` de chaque entrée est retenu. */
export function readDesks(raw: unknown): NoestDesk[] {
  if (!isRec(raw)) return []
  const out: NoestDesk[] = []
  for (const value of Object.values(raw)) {
    if (!isRec(value)) continue
    const code = typeof value.code === 'string' ? value.code.trim().toUpperCase() : ''
    if (!/^\d{1,2}[A-Z]$/.test(code)) continue
    const name = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : code
    const commune = typeof value.commune === 'string' && value.commune.trim() ? value.commune.trim() : null
    out.push({ code, name, commune, wilayaId: deskWilaya(code) })
  }
  return out.sort((a, b) => a.code.localeCompare(b.code, 'fr', { numeric: true }))
}

/** Cache des bureaux, par compte (empreinte du token) : 6 heures. */
export const NOEST_DESKS_TTL_MS = 6 * 3_600_000
const desksCache = new Map<string, { at: number; desks: NoestDesk[] }>()

/** Tests : vide le cache des bureaux. */
export function resetNoestDesksCache(): void {
  desksCache.clear()
}

/** Bureaux stop desk NOEST (cache 6 h). Lève sur une erreur NOEST. */
export async function getDesks(auth: NoestAuth, now: number = Date.now()): Promise<NoestDesk[]> {
  const key = accountKey(auth.apiToken)
  const hit = desksCache.get(key)
  if (hit && now - hit.at < NOEST_DESKS_TTL_MS) return hit.desks
  const desks = readDesks(await noestRequest('desks', auth))
  desksCache.set(key, { at: now, desks })
  return desks
}

// ── Création et validation ───────────────────────────────────────────────────

/** `type_id` NOEST (doc p.34). */
export const NOEST_TYPE = { LIVRAISON: 1, ECHANGE: 2, PICKUP: 3 } as const

/** Commande à créer (POST create/order, doc §3.1). Champs documentés uniquement. */
export interface NoestOrderInput {
  reference:     string
  client:        string
  phone:         string
  phone_2?:      string
  adresse:       string
  wilaya_id:     number
  commune:       string
  montant:       number
  produit:       string
  remarque?:     string
  type_id:       1 | 2 | 3
  stop_desk:     0 | 1
  station_code?: string
}

/**
 * POST create/order. Succès `{"success": true, "tracking", ...}`. Réponse
 * sans `tracking` : issue inconnue (la commande existe peut-être). Lève.
 */
export async function createOrder(auth: NoestAuth, input: NoestOrderInput): Promise<{ tracking: string }> {
  const raw = await noestRequest('create/order', auth, { method: 'POST', body: { user_guid: auth.userGuid, ...input } })
  const tracking = isRec(raw) && typeof raw.tracking === 'string' ? raw.tracking.trim() : ''
  if (!tracking || tracking.length > 64) throw new NoestError('unexpected', 200)
  return { tracking }
}

/** POST valid/order : la commande devient visible pour la logistique. « Déjà validée » : succès. Lève. */
export async function validateOrder(auth: NoestAuth, tracking: string): Promise<void> {
  try {
    await noestRequest('valid/order', auth, { method: 'POST', body: { user_guid: auth.userGuid, tracking } })
  } catch (err) {
    if (isNoestAlreadyValidated(err)) return
    throw err
  }
}
