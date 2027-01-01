// lib/delivery/ecom-delivery/client.ts — Flowmerce
//
// Client HTTP de l'API publique E-com Delivery (docs/livraison/ecom-delivery-api.md,
// doc officielle v2.156). STRICTEMENT SERVEUR : il manipule la KEY et le Token
// du marchand.
//
// Base FIXE : https://ecom-dz.com/api_v2/ (jamais saisie, jamais lue des
// identifiants). Authentification : en-têtes `X-API-Key` et `X-API-Token`.
//
// Quotas : 50 requêtes par minute, 2 000 par heure, 20 000 par jour ; place
// réservée avant chaque appel (limiteur partagé avec Ecotrack, même logique).
// Délai : 30 s.
//
// Erreurs (doc « Erreurs globales ») : `{"error": {"code", "message", "details"?}}`.
// Seuls les CODES sont testés, jamais les textes :
//   · 401 : KEY ou Token refusé ; 429 : quota ; 422 : validation ;
//   · 403 `fournisseur_bloque` : compte bloqué, création refusée mais TOUT LE
//     RESTE de l'API fonctionne. Ce n'est PAS un identifiant refusé : la
//     connexion ne passe pas « à reconnecter » ;
//   · 404 `colis_introuvable` : colis inconnu de ce compte.
// La création répond 201 MÊME QUAND LA LIGNE EST REFUSÉE : `resultats[0].ok`
// est toujours lu, le statut HTTP ne prouve rien.
//
// Sécurité : ni la KEY, ni le Token ne figurent dans un journal, une URL ou un
// message d'erreur ; ils sont retirés du motif d'un refus.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { DeliveryProviderError, UNREADABLE_BODY, withDiagnostic, type DeliveryErrorCode } from '@/lib/delivery/errors'
import { createEcotrackLimiter, EcotrackQuotaError } from '@/lib/delivery/ecotrack/rate-limit'

export const ECOM_API_BASE = 'https://ecom-dz.com/api_v2/'
export const ECOM_CARRIER  = 'E-com Delivery'
const TIMEOUT_MS = 30_000
/** Lot de POST /colis/historique : 40 colis au plus (doc « Historique des colis »). */
export const ECOM_HISTORY_BATCH = 40
/** Longueur maximale de `id_externe` (doc « Création de colis »). */
export const ECOM_EXTERNAL_ID_MAX = 20
/** Quotas documentés, par compte. */
export const ECOM_RATE_LIMITS = [
  { count: 50,     windowMs: 60_000 },
  { count: 2_000,  windowMs: 3_600_000 },
  { count: 20_000, windowMs: 86_400_000 },
] as const
const DEFAULT_BLOCK_MS = 60_000

export class EcomError extends DeliveryProviderError {
  readonly carrier = ECOM_CARRIER
  constructor(
    code: DeliveryErrorCode,
    status?: number,
    detail?: string,
    /** Code stable donné par l'API (`total_insuffisant`, `fournisseur_bloque`…). */
    readonly apiCode?: string,
    /** Refus explicite : rien n'a été créé. */
    refused = false,
    /** `total_insuffisant` : montant minimum exact à encaisser, en DA. */
    readonly minimum?: number,
  ) {
    super(code, `E-com Delivery : ${code}${status ? ` (HTTP ${status})` : ''}${apiCode ? ` [${apiCode}]` : ''}`, status, detail, refused)
    this.name = 'EcomError'
  }
}

/** Accès d'un marchand. */
export interface EcomAuth {
  apiKey:   string
  apiToken: string
}

// ── Limiteur ─────────────────────────────────────────────────────────────────

let limiter = createEcotrackLimiter(ECOM_RATE_LIMITS)

/** Tests : repart d'un limiteur vierge. */
export function resetEcomLimiter(): void {
  limiter = createEcotrackLimiter(ECOM_RATE_LIMITS)
}

/** Clé d'un compte : empreinte de la KEY, fixe pour un compte (jamais la KEY). */
function accountKey(apiKey: string): string {
  return `ecom|${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`
}

// ── Requête ──────────────────────────────────────────────────────────────────

interface RequestOptions {
  method?: 'GET' | 'POST'
  /** La création attend un TABLEAU, les autres endpoints un objet. */
  body?:   Record<string, unknown> | ReadonlyArray<Record<string, unknown>>
  query?:  Record<string, string>
  signal?: AbortSignal
}

const DETAIL_MAX = 400

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)

function mapStatus(status: number): DeliveryErrorCode {
  // 403 : compte bloqué (`fournisseur_bloque`), jamais un identifiant refusé.
  if (status === 401) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unreachable'
  return 'unexpected'
}

/** Texte affichable au marchand : secrets retirés, espaces réduits, tronqué. */
function cleanDetail(parts: readonly string[], auth: EcomAuth): string | undefined {
  let detail = [...new Set(parts.map((p) => p.trim()).filter(Boolean))].join(' · ').replace(/\s+/g, ' ').trim()
  for (const secret of [auth.apiKey, auth.apiToken]) {
    if (secret) detail = detail.split(secret).join('••••')
  }
  if (!detail) return undefined
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail
}

/** `{error: {code, message, details}}` (ou, pour un guichet fermé, `{detail: {error}}`). */
function errorBody(json: unknown): { code?: string; message?: string; details: unknown } {
  const root = isRec(json) ? json : {}
  const e = isRec(root.error) ? root.error : isRec(root.detail) && isRec(root.detail.error) ? root.detail.error : {}
  return {
    code:    typeof e.code === 'string' && /^[a-z0-9_]{2,64}$/i.test(e.code.trim()) ? e.code.trim().toLowerCase() : undefined,
    message: typeof e.message === 'string' ? e.message : undefined,
    details: e.details,
  }
}

/** Motif lisible : message, puis champs fautifs d'une validation (`{champ, raison}`). */
function refusalDetail(e: ReturnType<typeof errorBody>, auth: EcomAuth): string | undefined {
  const fields = Array.isArray(e.details)
    ? e.details.flatMap((d) => isRec(d) && typeof d.raison === 'string'
      ? [`${typeof d.champ === 'string' ? `${d.champ} : ` : ''}${d.raison}`]
      : [])
    : []
  return cleanDetail([e.message ?? '', ...fields], auth)
}

const minimumOf = (details: unknown): number | undefined => {
  const n = isRec(details) ? Number(details.total_minimum) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** Appel à l'API E-com Delivery. `path` : relatif à /api_v2/. Lève toujours un `EcomError`. */
export async function ecomRequest(path: string, auth: EcomAuth, options: RequestOptions = {}): Promise<unknown> {
  const url = new URL(path.replace(/^\/+/, ''), ECOM_API_BASE)
  if (url.origin !== new URL(ECOM_API_BASE).origin || !url.pathname.startsWith('/api_v2/')) {
    throw new EcomError('unexpected')
  }
  for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v)
  const headers: Record<string, string> = {
    Accept:        'application/json',
    'X-API-Key':   auth.apiKey,
    'X-API-Token': auth.apiToken,
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  const account = accountKey(auth.apiKey)
  try {
    await limiter.acquire(account, { signal: options.signal })
  } catch (err) {
    throw new EcomError(err instanceof EcotrackQuotaError ? 'rate_limited' : 'timeout')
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
    throw new EcomError(signal.aborted ? 'timeout' : 'unreachable')
  }

  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after'))
    limiter.block(account, Number.isFinite(retry) && retry > 0 ? retry * 1000 : DEFAULT_BLOCK_MS)
    await res.body?.cancel().catch(() => {})
    throw new EcomError('rate_limited', 429)
  }

  let json: unknown = null
  let readable = true
  try {
    const text = (await res.text()).slice(0, 2_000_000)
    json = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    readable = false
  }
  if (res.ok && readable) return json

  // Diagnostic d'une réponse inattendue : journal seulement (`withDiagnostic`).
  const secrets = [auth.apiKey, auth.apiToken]
  if (!readable) {
    const code = res.ok ? 'unexpected' : mapStatus(res.status)
    throw withDiagnostic(new EcomError(code, res.status), UNREADABLE_BODY, secrets)
  }
  const code = mapStatus(res.status)
  const e = errorBody(json)
  throw withDiagnostic(
    new EcomError(
      code,
      res.status,
      code === 'unexpected' ? refusalDetail(e, auth) : undefined,
      e.code,
      // Compte bloqué : « aucun colis n'est créé », refus certain.
      e.code === 'fournisseur_bloque',
      minimumOf(e.details),
    ),
    // `message` est sous `error` : remonté pour le diagnostic.
    e.message ? { message: e.message } : json,
    secrets,
  )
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

const looseFlag = z.unknown().transform((v): boolean | null =>
  v === true || v === 1 || v === '1' ? true : v === false || v === 0 || v === '0' ? false : null)

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

// ── Compte (GET /test) ───────────────────────────────────────────────────────

export interface EcomAccount {
  name:       string | null
  /** Le compte gère un stock : chaque colis doit porter une `ref_article`. null : inconnu. */
  stock:      boolean | null
  /** Colis sans montant à encaisser autorisés. null : inconnu. */
  zeroAmount: boolean | null
}

const AccountSchema = z.object({
  id_fournisseur:  looseNumber,
  nom_fournisseur: nullableString,
  stock:           looseFlag,
  colis_0da:       looseFlag,
}).passthrough()

/** GET /test : vérifie les identifiants et donne la configuration du compte. Lève. */
export async function getEcomAccount(auth: EcomAuth, options: { signal?: AbortSignal } = {}): Promise<EcomAccount> {
  const parsed = AccountSchema.safeParse(await ecomRequest('test', auth, options))
  // Une page HTML ou un objet sans compte n'est pas une connexion réussie.
  if (!parsed.success || (parsed.data.id_fournisseur === null && parsed.data.nom_fournisseur === null)) {
    throw new EcomError('unexpected', 200)
  }
  return { name: parsed.data.nom_fournisseur, stock: parsed.data.stock, zeroAmount: parsed.data.colis_0da }
}

// ── Tarifs (GET /tarifs) ─────────────────────────────────────────────────────

/** Tarif de livraison du marchand vers une wilaya, par mode, en DA. */
export interface EcomTariff {
  home:     number | null
  stopDesk: number | null
}

/** Tarif vers cette wilaya ; null si elle n'est pas dans la grille. Lève. */
export async function getEcomTariff(
  auth:    EcomAuth,
  wilaya:  number,
  options: { signal?: AbortSignal } = {},
): Promise<EcomTariff | null> {
  const raw = await ecomRequest('tarifs', auth, options)
  const row = listOf(isRec(raw) ? raw.wilayas : null).find((w) => isRec(w) && Number(w.wilaya) === wilaya)
  if (!isRec(row)) return null
  // `annuler` est le frais d'annulation, jamais un plancher : il n'est pas lu.
  return { home: looseNumber.parse(row.domicile), stopDesk: looseNumber.parse(row.stopdesk) }
}

// ── Bureaux et communes ──────────────────────────────────────────────────────

export interface EcomDesk {
  /** `code_stopdesk` (`16B`) : valeur envoyée à la création. */
  code:    string
  name:    string
  commune: string | null
}

/** GET /stopdesks : bureaux d'une wilaya, triés par nom. Lève. */
export async function getEcomDesks(
  auth:    EcomAuth,
  wilaya:  number,
  options: { signal?: AbortSignal } = {},
): Promise<EcomDesk[]> {
  const raw = await ecomRequest('stopdesks', auth, { query: { id_wilaya: String(wilaya) }, signal: options.signal })
  const out: EcomDesk[] = []
  for (const d of listOf(raw)) {
    // Le filtre du transporteur est revérifié : jamais un bureau d'une autre wilaya.
    if (!isRec(d) || Number(d.id_wilaya) !== wilaya) continue
    const code = nullableString.parse(d.code_stopdesk)
    if (!code || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,9}$/.test(code)) continue
    out.push({ code, name: nullableString.parse(d.nom_bureau) ?? code, commune: nullableString.parse(d.commune) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
}

/** GET /communes : noms des communes livrables d'une wilaya, triés. Lève. */
export async function getEcomCommunes(
  auth:    EcomAuth,
  wilaya:  number,
  options: { signal?: AbortSignal } = {},
): Promise<string[]> {
  const raw = await ecomRequest('communes', auth, { query: { id_wilaya: String(wilaya) }, signal: options.signal })
  const names = listOf(raw).flatMap((c) => {
    if (!isRec(c) || Number(c.id_wilaya) !== wilaya || looseFlag.parse(c.livrable) === false) return []
    const name = nullableString.parse(c.commune)
    return name ? [name] : []
  })
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'fr'))
}

// ── Colis ────────────────────────────────────────────────────────────────────

/** Étape du parcours d'un colis. */
export interface EcomStep {
  label: string | null
  date:  string | null
}

/**
 * Détail d'un colis. L'API ne renvoie NI l'adresse, NI le second téléphone ;
 * pour un colis stop desk, `commune` est celle du BUREAU, pas celle du client.
 */
export interface EcomParcel {
  tracking:   string
  externalId: string | null
  /** Situation (avancement commercial) : libellé. */
  situation:  string | null
  /** État logistique (état physique) : libellé. */
  logistic:   string | null
  client:     string | null
  phone:      string | null
  commune:    string | null
  wilayaId:   number | null
  article:    string | null
  stopDesk:   boolean | null
  deskCode:   string | null
  history:    EcomStep[]
}

const StepSchema = z.object({ situation: nullableString, date: nullableString }).passthrough()

const ParcelSchema = z.object({
  tracking:       nullableString,
  id_externe:     nullableString,
  situation:      nullableString,
  etat_logistique: nullableString,
  nom_complet:    nullableString,
  mobile:         nullableString,
  commune:        nullableString,
  id_wilaya:      looseNumber,
  article:        nullableString,
  stopdesk:       looseFlag,
  code_stopdesk:  nullableString,
}).passthrough()

function toSteps(v: unknown): EcomStep[] {
  return listOf(v).flatMap((x) => {
    const p = StepSchema.safeParse(x)
    return p.success ? [{ label: p.data.situation, date: p.data.date }] : []
  })
}

/** N° de suivi utilisable, en majuscules (`ECBGB031`) ; null : aucun appel possible. */
export function cleanEcomTracking(raw: string | null | undefined): string | null {
  const v = raw?.trim().toUpperCase()
  return v && /^[A-Z0-9_-]{4,32}$/.test(v) ? v : null
}

/**
 * GET /colis/{tracking} : détail et parcours. `null` : colis inconnu de ce
 * compte (404 `colis_introuvable`). Tout autre échec lève.
 * Un colis supprimé est encore renvoyé, à l'état « Supprimée ».
 */
export async function getEcomParcel(
  auth:     EcomAuth,
  tracking: string,
  options:  { signal?: AbortSignal } = {},
): Promise<EcomParcel | null> {
  let raw: unknown
  try {
    raw = await ecomRequest(`colis/${encodeURIComponent(tracking)}`, auth, options)
  } catch (err) {
    if (err instanceof EcomError && err.status === 404 && err.apiCode === 'colis_introuvable') return null
    throw err
  }
  const parsed = ParcelSchema.safeParse(raw)
  // Réponse d'un autre colis, ou sans n° de suivi : jamais retenue.
  if (!parsed.success || parsed.data.tracking?.toUpperCase() !== tracking.toUpperCase()) {
    throw withDiagnostic(new EcomError('unexpected', 200), raw, [auth.apiKey, auth.apiToken])
  }
  const p = parsed.data
  return {
    tracking:   p.tracking!,
    externalId: p.id_externe,
    situation:  p.situation,
    logistic:   p.etat_logistique,
    client:     p.nom_complet,
    phone:      p.mobile,
    commune:    p.commune,
    wilayaId:   p.id_wilaya,
    article:    p.article,
    stopDesk:   p.stopdesk,
    deskCode:   p.code_stopdesk,
    history:    toSteps(isRec(raw) ? raw.historique : null),
  }
}

/** Colis trouvé par sa référence externe (POST /colis/statuts). */
export interface EcomParcelRef {
  tracking:  string
  situation: string | null
  logistic:  string | null
}

/**
 * POST /colis/statuts : colis de ce compte portant cette référence externe
 * (`id_externe`). Plusieurs colis peuvent la porter. Référence trop longue
 * (plus de 20 caractères) : aucun colis ne peut la porter, aucun appel. Lève.
 */
export async function findEcomParcelsByExternalId(
  auth:       EcomAuth,
  externalId: string,
  options:    { signal?: AbortSignal } = {},
): Promise<EcomParcelRef[]> {
  const wanted = externalId.trim()
  if (!wanted || wanted.length > ECOM_EXTERNAL_ID_MAX) return []
  const raw = await ecomRequest('colis/statuts', auth, {
    method: 'POST', body: { id_externes: [wanted] }, signal: options.signal,
  })
  // Liste absente : on ne peut pas conclure « aucun colis ».
  if (!isRec(raw) || !Array.isArray(raw.id_externes)) {
    throw withDiagnostic(new EcomError('unexpected', 200), raw, [auth.apiKey, auth.apiToken])
  }
  const out: EcomParcelRef[] = []
  for (const group of raw.id_externes) {
    if (!isRec(group) || nullableString.parse(group.id_externe) !== wanted) continue
    for (const c of listOf(group.colis)) {
      const tracking = isRec(c) ? nullableString.parse(c.tracking) : null
      if (!isRec(c) || !tracking) continue
      out.push({ tracking, situation: nullableString.parse(c.situation), logistic: nullableString.parse(c.etat_logistique) })
    }
  }
  return out
}

/**
 * POST /colis/historique : parcours de `ECOM_HISTORY_BATCH` colis au plus, en
 * un appel. Colis inconnu (`trouve: false`) : absent de la Map. Lève.
 */
export async function getEcomHistories(
  auth:      EcomAuth,
  trackings: readonly string[],
  options:   { signal?: AbortSignal } = {},
): Promise<Map<string, EcomStep[]>> {
  const out = new Map<string, EcomStep[]>()
  if (trackings.length === 0) return out
  if (trackings.length > ECOM_HISTORY_BATCH) throw new EcomError('unexpected')
  const raw = await ecomRequest('colis/historique', auth, {
    method: 'POST', body: { trackings: [...trackings] }, signal: options.signal,
  })
  const wanted = new Set(trackings)
  for (const r of listOf(isRec(raw) ? raw.resultats : null)) {
    if (!isRec(r) || r.trouve === false) continue
    const tracking = nullableString.parse(r.tracking)
    if (tracking && wanted.has(tracking)) out.set(tracking, toSteps(r.historique))
  }
  return out
}

// ── Création (POST /colis) ───────────────────────────────────────────────────

/**
 * Colis à créer. Champs documentés uniquement : un champ inconnu fait refuser
 * la demande (422). `tracking` et `source` ne s'envoient pas.
 */
export interface EcomParcelInput {
  nom_complet:      string
  mobile_1:         string
  id_wilaya:        number
  /** À domicile seulement (ignorée en stop desk). */
  commune?:         string
  /** En stop desk seulement. */
  code_stopdesk?:   string
  adresse?:         string
  article:          string
  quantite:         number
  total:            number
  stopdesk:         0 | 1
  echange:          0 | 1
  note_fournisseur: string
  id_externe:       string
  /** 1 : confirmé aussitôt (« En Traitement ») ; 0 : reste « En Préparation ». */
  confirmee:        0 | 1
}

export interface EcomCreatedParcel {
  tracking: string
  /** Tarif de livraison, en DA ; null s'il n'est pas donné. */
  fee:      number | null
}

/**
 * POST /colis, un seul colis dans le lot. Refus de la ligne (`ok: false`) :
 * `EcomError` refusée, rien n'a été créé. Réponse sans n° de suivi lisible :
 * issue inconnue, le colis existe peut-être. Lève.
 */
export async function createEcomParcel(auth: EcomAuth, input: EcomParcelInput): Promise<EcomCreatedParcel> {
  const raw  = await ecomRequest('colis', auth, { method: 'POST', body: [{ ...input }] })
  const line = listOf(isRec(raw) ? raw.resultats : null)[0]
  const secrets = [auth.apiKey, auth.apiToken]
  if (!isRec(line)) throw withDiagnostic(new EcomError('unexpected', 201), raw, secrets)
  if (line.ok === false) {
    const apiCode = typeof line.code === 'string' ? line.code.trim().toLowerCase() : undefined
    throw new EcomError(
      'unexpected', 201, cleanDetail([typeof line.erreur === 'string' ? line.erreur : ''], auth), apiCode, true, minimumOf(line.details),
    )
  }
  const tracking = nullableString.parse(line.tracking)
  if (line.ok !== true || !tracking || tracking.length > 64) throw withDiagnostic(new EcomError('unexpected', 201), raw, secrets)
  return { tracking, fee: looseNumber.parse(line.tarif_si_livrer) }
}
