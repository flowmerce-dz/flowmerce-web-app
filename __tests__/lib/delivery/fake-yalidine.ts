// Faux serveur Yalidine pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat connu :
//   en-têtes X-API-ID / X-API-TOKEN exigés ; identifiants inconnus → 401 ;
//   GET  /v1/wilayas                            → { has_more, data, links }
//   GET  /v1/parcels?order_id=[&is_exchange=1]  → { has_more, data, links }
//   GET  /v1/centers?wilaya_id=|center_id=      → { has_more, data, links } (`centersPageSize`)
//   GET  /v1/fees/?from_wilaya_id=&to_wilaya_id= → { oversize_fee, per_commune } (doc §7) ; `fees` null : 500
//   GET  /v1/parcels/:tracking                  → { has_more, data: [colis] } ; inconnu :
//                                                 200 { total_data: 0, data: [] } (vraie API)
//   GET  /v1/histories/:tracking                → { has_more, data, links }
//   POST /v1/parcels (tableau)                  → { [order_id]: { success, tracking, message } }
//   DELETE /v1/parcels/:tracking                → { tracking, deleted } (doc §3.4 ; enveloppe réelle
//                                                 non documentée) ; réponse programmable (`deleteResult`)
// En GET, firstname / familyname / contact_phone / address sont MASQUÉS.
// Une réponse peut être programmée (statut, en-têtes, corps), une panne réseau
// ou un appel qui ne répond jamais (seul le signal l'interrompt).

export const FAKE_API_ID    = 'yal_api_id_123'
export const FAKE_API_TOKEN = 'yal_token_' + 'z'.repeat(32)

export type FakeYalParcel = Record<string, unknown> & { tracking: string; order_id: string }

export function yalParcel(overrides: Partial<FakeYalParcel> = {}): FakeYalParcel {
  return {
    tracking:         `yal-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    order_id:         'CMD-1',
    firstname:        'A****',
    familyname:       'B****',
    contact_phone:    '0********6',
    address:          '***********',
    last_status:      'Livré',
    date_last_status: '2026-12-01 10:00:00',
    date_creation:    '2026-11-28 09:00:00',
    from_wilaya_id:   16,
    from_wilaya_name: 'Alger',
    to_wilaya_id:     31,
    to_wilaya_name:   'Oran',
    to_commune_id:    3101,
    to_commune_name:  'Oran',
    is_stopdesk:      0,
    stopdesk_id:      null,
    has_exchange:     0,
    is_exchange:      false,
    parcel_sub_type:  null,
    product_list:     'Nike Air Max 42',
    price:            8900,
    declared_value:   8900,
    do_insurance:     false,
    freeshipping:     false,
    length:           30,
    width:            20,
    height:           12,
    weight:           2,
    ...overrides,
  }
}

export interface ProgrammedResponse {
  status:   number
  headers?: Record<string, string>
  body?:    unknown
}

type Failure = { kind: 'network' } | { kind: 'hang' } | ({ kind: 'response' } & ProgrammedResponse)

export function createFakeYalidine() {
  const state = {
    parcels:   [] as FakeYalParcel[],
    histories: {} as Record<string, { status: string; date_status: string; reason: string | null }[]>,
    wilayas:   [{ id: 16, name: 'Alger' }, { id: 31, name: 'Oran' }],
    // Volontairement non triés par commune ; le dernier est d'une autre wilaya.
    centers:   [
      { center_id: 31001,  name: 'Agence Oran Centre',       address: '5 boulevard de la Soummam, Oran', commune_id: 3101, commune_name: 'Oran',        wilaya_id: 31, wilaya_name: 'Oran' },
      { center_id: 310201, name: 'Agence Bir El Djir',       address: 'Cité Akid Lotfi, Bir El Djir',    commune_id: 3102, commune_name: 'Bir El Djir', wilaya_id: 31, wilaya_name: 'Oran' },
      { center_id: 163001, name: 'Centre de Bordj El Kiffan', address: 'Route de Bordj El Kiffan',       commune_id: 1630, commune_name: 'Bordj El Kiffan', wilaya_id: 16, wilaya_name: 'Alger' },
    ] as Record<string, unknown>[],
    fees: {
      from_wilaya_name: 'Alger', to_wilaya_name: 'Oran', zone: 2, retour_fee: 200, oversize_fee: 50,
      per_commune: {
        3101: { commune_id: 3101, commune_name: 'Oran',        express_home: 700, express_desk: 450, economic_home: null, economic_desk: null },
        3102: { commune_id: 3102, commune_name: 'Bir El Djir', express_home: 750, express_desk: 500, economic_home: null, economic_desk: null },
      },
    } as Record<string, unknown> | null,
    /** Centres par page de GET /centers. */
    centersPageSize: 100,
    /** Colis annexe d'échange que Yalidine ajoute à la création, par order_id du colis principal. */
    exchangeAnnex: {} as Record<string, FakeYalParcel>,
    created:   [] as unknown[],
    /** Réponse de création programmée, par order_id. */
    createResult: {} as Record<string, { success: boolean; tracking?: string; message?: string }>,
    /** Réponse de suppression programmée, par tracking (corps renvoyé tel quel, en 200). */
    deleteResult: {} as Record<string, unknown>,
    deleted:   [] as string[],
    requests:  [] as { method: string; url: URL; headers: Headers; body: unknown }[],
    queue:     [] as Failure[],
  }

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  const page = (data: unknown[]) => json(200, { has_more: false, total_data: data.length, data, links: {} })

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
      // Ne répond jamais : seul le signal (délai dépassé) interrompt l'appel.
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    }
    if (next?.kind === 'response') return json(next.status, next.body ?? {}, next.headers)

    if (headers.get('x-api-id') !== FAKE_API_ID || headers.get('x-api-token') !== FAKE_API_TOKEN) {
      return json(401, { error: { message: 'Unauthenticated' } })
    }

    const path = url.pathname.replace(/^\/v1\//, '')
    if (method === 'GET' && path === 'wilayas') return page(state.wilayas)
    if (method === 'GET' && path === 'parcels') {
      const order = url.searchParams.get('order_id')
      const onlyExchange = url.searchParams.get('is_exchange') === '1'
      return page(state.parcels.filter((p) => p.order_id === order && (!onlyExchange || p.is_exchange === true || p.is_exchange === 1)))
    }
    if (method === 'GET' && path === 'fees/') return state.fees ? json(200, state.fees) : json(500, {})
    if (method === 'GET' && path === 'centers') {
      const only  = (key: string, c: Record<string, unknown>) => !url.searchParams.has(key) || String(c[key]) === url.searchParams.get(key)
      const all   = state.centers.filter((c) => only('wilaya_id', c) && only('center_id', c))
      const n     = Number(url.searchParams.get('page') ?? '1')
      const more  = all.length > n * state.centersPageSize
      const next  = new URL(url)
      next.searchParams.set('page', String(n + 1))
      return json(200, {
        has_more: more, total_data: all.length,
        data: all.slice((n - 1) * state.centersPageSize, n * state.centersPageSize), links: more ? { next: next.toString() } : {},
      })
    }
    if (method === 'GET' && path.startsWith('parcels/')) {
      const p = state.parcels.find((x) => x.tracking === decodeURIComponent(path.slice(8)))
      // Colis inconnu : 200 et liste vide, comme la vraie API (pas de 404).
      return p ? json(200, { has_more: false, data: [p] }) : json(200, { total_data: 0, data: [] })
    }
    if (method === 'GET' && path.startsWith('histories/')) {
      return page(state.histories[decodeURIComponent(path.slice(10))] ?? [])
    }
    if (method === 'POST' && path === 'parcels') {
      const out: Record<string, unknown> = {}
      for (const p of body as { order_id: string }[]) {
        state.created.push(p)
        out[p.order_id] = state.createResult[p.order_id]
          ?? { success: true, order_id: p.order_id, tracking: `yal-NEW${state.created.length}`, import_id: 1, label: 'x', message: '' }
        const result = out[p.order_id] as { success: boolean; tracking?: string }
        if (result.success && result.tracking) {
          state.parcels.push(yalParcel({ ...(p as Record<string, unknown>), tracking: result.tracking, order_id: p.order_id, last_status: 'En préparation' }))
          const annex = state.exchangeAnnex[p.order_id]
          if (annex) state.parcels.push(annex)
        }
      }
      return json(200, out)
    }
    if (method === 'DELETE' && path.startsWith('parcels/')) {
      const tracking = decodeURIComponent(path.slice(8))
      const i = state.parcels.findIndex((x) => x.tracking === tracking)
      if (i < 0) return json(200, { tracking, deleted: false })
      if (tracking in state.deleteResult) return json(200, state.deleteResult[tracking])
      state.parcels.splice(i, 1)
      state.deleted.push(tracking)
      return json(200, { tracking, deleted: true })
    }
    return json(404, {})
  }

  return {
    ...state,
    state,
    fetch,
    /** Programme la prochaine réponse (avant toute vérification). */
    respond(r: ProgrammedResponse) { state.queue.push({ kind: 'response', ...r }) },
    networkError() { state.queue.push({ kind: 'network' }) },
    hang() { state.queue.push({ kind: 'hang' }) },
  }
}
