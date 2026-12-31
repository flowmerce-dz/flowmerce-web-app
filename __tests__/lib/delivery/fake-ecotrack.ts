// Faux serveur Ecotrack pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat documenté (docs/livraison/ecotrack-api.md), sur
// PLUSIEURS hôtes (une plateforme par société) : chaque hôte a son token.
//   base https://<hôte>/api/v1/, `Authorization: Bearer <token>` exigé
//   (token inconnu de CET hôte → 401) ;
//   GET  validate/token?api_token=    → "VALID_TOKEN" | "INVALID_TOKEN" | "TOKEN_NOT_ALLOWED"
//                                       (sans api_token : INVALID_TOKEN, sans 401)
//   GET  get/orders?page&start_date&end_date&tracking → page Laravel, 40 par page
//   GET  get/tracking/info?tracking=  → { recipientName, shippedBy, originCity, destLocationCity, activity }
//                                       (colis inconnu : 404)
//   GET  get/trackings/info?trackings[]= → { "<tracking>": { activity } } (forme supposée)
//   GET  get/orders/status?api_token&trackings= → { "<tracking>": { status, order_id, driver_phone,
//                                       desk_phone, desk_commune, desk_map_link, desk_address,
//                                       estimated_fee, activity } } (forme supposée ; champs `desk_*`
//                                       renseignés pour un colis en stop desk : `state.desks`)
//   GET  get/communes?wilaya_id=      → [{ nom, wilaya_id, code_postal, has_stop_desk, is_active }]
//                                       (`state.communes`, sans identifiant)
//   GET  get/fees                     → { livraison: [...], pickup: [...], echnage: [...], ... }
//   POST create/order                 → { success: true, tracking } ; résultat programmable
//                                       (ex. HTTP 200 { success: false, error: 10002 })
//   POST valid/order                  → { success: true }
// Données client EN CLAIR. Une réponse peut être programmée (statut, en-têtes,
// corps), une panne réseau ou un appel qui ne répond jamais (seul le signal
// l'interrompt).

export const FAKE_ECOTRACK_TOKEN = 'eco_token_' + 'e'.repeat(40)
const PER_PAGE = 40

export interface FakeActivity {
  date:   string
  time:   string
  status: string
  scanLocation?: string
}

export type FakeEcotrackOrder = Record<string, unknown> & { tracking: string; reference: string | null; status: string }

let seq = 2_100_000
export function ecotrackOrder(overrides: Partial<FakeEcotrackOrder> = {}): FakeEcotrackOrder {
  const n = ++seq
  return {
    tracking:         `ECQFLD${n}`,
    reference:        'CMD-1',
    client:           'Ahmed Benali',
    phone:            '0555123456',
    phone_2:          null,
    adresse:          '12 rue des Oliviers',
    commune:          'Bir Mourad Raïs',
    wilaya_id:        16,
    montant:          8900,
    tarif_prestation: 600,
    tarif_retour:     300,
    type_id:          1,
    created_at:       '2026-12-01 10:00:00',
    payment_id:       null,
    return_id:        null,
    status:           'livre_non_encaisse',
    products:         'Nike Air Max 42',
    ...overrides,
  }
}

export interface ProgrammedResponse {
  status:   number
  headers?: Record<string, string>
  body?:    unknown
}

type Failure = { kind: 'network' } | { kind: 'hang' } | ({ kind: 'response' } & ProgrammedResponse)

export function createFakeEcotrack(hosts: Record<string, string>) {
  const state = {
    /** Token accepté par hôte. */
    tokens:     { ...hosts } as Record<string, string>,
    /** Réponse de validate/token par hôte (défaut VALID_TOKEN si le token est le bon). */
    tokenCheck: {} as Record<string, unknown>,
    orders:     [] as FakeEcotrackOrder[],
    /** Bureau du colis (get/orders/status), par tracking ; absent : domicile (champs `desk_*` vides). */
    desks:      {} as Record<string, { desk_commune?: string; desk_address?: string; desk_phone?: string; desk_map_link?: string }>,
    /** Communes livrables (get/communes), toutes wilayas. */
    communes:   [] as { nom: string; wilaya_id: number; code_postal: string; has_stop_desk: number; is_active: number }[],
    /** Historique par tracking ; absent : colis inconnu de get/tracking/info. */
    activity:   {} as Record<string, FakeActivity[]>,
    created:    [] as Record<string, unknown>[],
    validated:  [] as Record<string, unknown>[],
    /** Réponse de création programmée, par `reference`. */
    createResult: {} as Record<string, ProgrammedResponse>,
    /** Réponse de valid/order programmée (toutes). */
    validateResult: null as ProgrammedResponse | null,
    fees:       {
      livraison: [{ wilaya_id: 16, tarif: 600, tarif_stopdesk: 400 }],
      pickup:    [{ wilaya_id: 16, tarif: 500, tarif_stopdesk: 350 }],
      echnage:   [{ wilaya_id: 16, tarif: 700, tarif_stopdesk: 450 }],
    } as Record<string, unknown>,
    requests:   [] as { method: string; url: URL; headers: Headers; body: unknown }[],
    queue:      [] as Failure[],
  }

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

  async function fetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
    const url     = new URL(String(input))
    const headers = new Headers(init.headers)
    const method  = init.method ?? 'GET'
    const body    = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    state.requests.push({ method, url, headers, body })
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError')

    const next = state.queue.shift()
    if (next?.kind === 'network') throw new TypeError('fetch failed')
    if (next?.kind === 'hang') {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    }
    if (next?.kind === 'response') return json(next.status, next.body ?? {}, next.headers)

    const host = url.host
    if (url.protocol !== 'https:' || !(host in state.tokens) || !url.pathname.startsWith('/api/v1/')) {
      throw new TypeError(`fetch failed (hôte inconnu du faux serveur : ${host})`)
    }
    const path = url.pathname.replace(/^\/api\/v1\//, '')

    if (method === 'GET' && path === 'validate/token') {
      const given = url.searchParams.get('api_token')
      if (host in state.tokenCheck) return json(200, state.tokenCheck[host])
      return json(200, given === state.tokens[host] ? 'VALID_TOKEN' : 'INVALID_TOKEN')
    }

    if (headers.get('authorization') !== `Bearer ${state.tokens[host]}`) {
      return json(401, { message: 'Unauthenticated.' })
    }

    if (method === 'GET' && path === 'get/orders') {
      const tracking = url.searchParams.get('tracking')
      const items = tracking ? state.orders.filter((o) => o.tracking === tracking) : state.orders
      const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'))
      const last = Math.max(1, Math.ceil(items.length / PER_PAGE))
      const data = items.slice((page - 1) * PER_PAGE, page * PER_PAGE)
      const nextUrl = page < last ? `https://${host}/api/v1/get/orders?page=${page + 1}` : null
      return json(200, {
        current_page: page, data, first_page_url: null, from: null, last_page: last,
        next_page_url: nextUrl, path: null, per_page: PER_PAGE, prev_page_url: null, to: null, total: items.length,
      })
    }
    if (method === 'GET' && path === 'get/tracking/info') {
      const tracking = url.searchParams.get('tracking') ?? ''
      const activity = state.activity[tracking]
      if (!activity) return json(404, { message: 'Not found' })
      return json(200, {
        recipientName: 'Ahmed Benali', shippedBy: 'Boutique', originCity: 'Alger', destLocationCity: 'Alger', activity,
      })
    }
    if (method === 'GET' && path === 'get/trackings/info') {
      const out: Record<string, unknown> = {}
      for (const t of url.searchParams.getAll('trackings[]')) {
        if (state.activity[t]) out[t] = { tracking: t, status: 'En livraison', activity: state.activity[t] }
      }
      return json(200, out)
    }
    if (method === 'GET' && path === 'get/orders/status') {
      if (url.searchParams.get('api_token') !== state.tokens[host]) return json(401, { message: 'Unauthenticated.' })
      const out: Record<string, unknown> = {}
      for (const t of (url.searchParams.get('trackings') ?? '').split(',').filter(Boolean)) {
        const order = state.orders.find((o) => o.tracking === t)
        if (!order) continue
        const desk = state.desks[t] ?? {}
        out[t] = {
          status: order.status, order_id: t, driver_phone: '0770000000',
          desk_phone: desk.desk_phone ?? null, desk_commune: desk.desk_commune ?? null,
          desk_map_link: desk.desk_map_link ?? null, desk_address: desk.desk_address ?? null,
          estimated_fee: 600, activity: state.activity[t] ?? [],
        }
      }
      return json(200, out)
    }
    if (method === 'GET' && path === 'get/communes') {
      const wilaya = url.searchParams.get('wilaya_id')
      return json(200, state.communes.filter((c) => !wilaya || c.wilaya_id === Number(wilaya)))
    }
    if (method === 'GET' && path === 'get/fees') return json(200, state.fees)

    if (method === 'POST' && path === 'create/order') {
      const input = body as Record<string, unknown>
      state.created.push(input)
      const programmed = state.createResult[String(input.reference)]
      if (programmed) return json(programmed.status, programmed.body ?? {}, programmed.headers)
      const order = ecotrackOrder({ ...input, client: input.nom_client, phone: input.telephone, status: 'prete_a_expedier' } as Partial<FakeEcotrackOrder>)
      state.orders.push(order)
      return json(200, { success: true, tracking: order.tracking })
    }
    if (method === 'POST' && path === 'valid/order') {
      state.validated.push(body as Record<string, unknown>)
      if (state.validateResult) return json(state.validateResult.status, state.validateResult.body ?? {})
      return json(200, { success: true })
    }
    return json(404, {})
  }

  return {
    state,
    fetch,
    /** Programme la prochaine réponse (avant toute vérification). */
    respond(r: ProgrammedResponse) { state.queue.push({ kind: 'response', ...r }) },
    networkError() { state.queue.push({ kind: 'network' }) },
    hang() { state.queue.push({ kind: 'hang' }) },
  }
}
