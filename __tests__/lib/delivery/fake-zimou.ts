// Faux serveur Zimou Express pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat documenté (docs/livraison/zimou-api.md) :
//   base https://zimou.express/api/v3/, en-tête `Authorization: Bearer <token>`
//   exigé ; token inconnu → 401 ;
//   GET  /user                          → { data: { … } }
//   GET  /packages?filter[query]=&page= → { data, links, meta } (15 par page) ;
//                                         recherche générique : sous-chaîne de
//                                         order_id, tracking_code ou nom du client
//   GET  /packages?filter[tracking_code]= → idem ; sous-chaîne du tracking_code
//   GET  /packages/{id}                 → { data: colis }
//   GET  /packages/{id}/histories       → { data, links, meta }
//   POST /packages                      → 201 { error: 0, order_id, message, data: { id, tracking_code, … } }
// Données client EN CLAIR (non masquées chez Zimou). Une réponse peut être
// programmée (statut, en-têtes, corps), une panne réseau ou un appel qui ne
// répond jamais (seul le signal l'interrompt).

export const FAKE_ZIMOU_TOKEN = 'zim_token_' + 'k'.repeat(40)
export const ZIMOU_ORIGIN     = 'https://zimou.express'
const PER_PAGE = 15

export type FakeZimouPackage = Record<string, unknown> & { id: number; tracking_code: string; order_id: string }

export interface FakeZimouHistory {
  status_id:   number | null
  status_name: string | null
  created_at:  string
}

let seq = 1000
export function zimouPackage(overrides: Partial<FakeZimouPackage> = {}): FakeZimouPackage {
  const id = ++seq
  return {
    id,
    uuid:              `uuid-${id}`,
    tracking_code:     `ZIM-${id}`,
    order_id:          'CMD-1',
    type:              'ecommerce',
    name:              'Nike Air Max 42',
    client_first_name: 'Benali',
    client_last_name:  'Ahmed',
    client_phone:      '0555123456',
    client_phone2:     null,
    address:           '12 rue des Oliviers',
    price:             8900,
    free_delivery:     0,
    can_be_opened:     1,
    delivery_type:     'Express',
    delivery_type_id:  2,
    wilaya:            'Oran',
    wilaya_id:         31,
    commune:           'Oran',
    commune_id:        3101,
    office_id:         null,
    weight:            1500,
    status_id:         8,
    status_name:       'LIVRÉ',
    ...overrides,
  }
}

export interface ProgrammedResponse {
  status:   number
  headers?: Record<string, string>
  body?:    unknown
}

type Failure = { kind: 'network' } | { kind: 'hang' } | ({ kind: 'response' } & ProgrammedResponse)

export function createFakeZimou() {
  const state = {
    packages:  [] as FakeZimouPackage[],
    histories: {} as Record<string, FakeZimouHistory[]>,
    created:   [] as Record<string, unknown>[],
    /** Réponse de création programmée, par order_id. */
    createResult: {} as Record<string, ProgrammedResponse>,
    requests:  [] as { method: string; url: URL; headers: Headers; body: unknown }[],
    queue:     [] as Failure[],
  }

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

  function paginate(url: URL, items: unknown[]) {
    const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'))
    const last = Math.max(1, Math.ceil(items.length / PER_PAGE))
    const data = items.slice((page - 1) * PER_PAGE, page * PER_PAGE)
    const next = new URL(url)
    next.searchParams.set('page', String(page + 1))
    return json(200, {
      data,
      links: { first: null, last: null, prev: null, next: page < last ? next.toString() : null },
      meta:  { current_page: page, last_page: last, per_page: PER_PAGE, total: items.length },
    })
  }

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

    if (url.origin !== ZIMOU_ORIGIN || !url.pathname.startsWith('/api/v3/')) return json(404, {})
    if (headers.get('authorization') !== `Bearer ${FAKE_ZIMOU_TOKEN}`) return json(401, { message: 'Unauthenticated.' })

    const path = url.pathname.replace(/^\/api\/v3\//, '')
    if (method === 'GET' && path === 'user') return json(200, { data: { id: 7, name: 'Boutique test' } })

    if (method === 'GET' && path === 'packages') {
      // filter[tracking_code] : sous-chaîne, casse ignorée (cas le plus large :
      // l'API réelle n'a pas pu être vérifiée sur ce point).
      const tc = url.searchParams.get('filter[tracking_code]')
      if (tc !== null) {
        return paginate(url, state.packages.filter((p) => p.tracking_code.toLowerCase().includes(tc.toLowerCase())))
      }
      const q = (url.searchParams.get('filter[query]') ?? '').toLowerCase()
      const hits = state.packages.filter((p) =>
        [p.order_id, p.tracking_code, p.client_first_name, p.client_last_name]
          .some((v) => typeof v === 'string' && v.toLowerCase().includes(q)))
      return paginate(url, hits)
    }
    const hist = path.match(/^packages\/([^/]+)\/histories$/)
    if (method === 'GET' && hist) {
      const id = decodeURIComponent(hist[1])
      if (!state.packages.some((p) => String(p.id) === id)) return json(404, { message: 'Not found' })
      return paginate(url, state.histories[id] ?? [])
    }
    const one = path.match(/^packages\/([^/]+)$/)
    if (method === 'GET' && one) {
      const p = state.packages.find((x) => String(x.id) === decodeURIComponent(one[1]))
      return p ? json(200, { data: p }) : json(404, { message: 'Not found' })
    }
    if (method === 'POST' && path === 'packages') {
      const input = body as Record<string, unknown>
      state.created.push(input)
      const programmed = state.createResult[String(input.order_id)]
      if (programmed) return json(programmed.status, programmed.body ?? {}, programmed.headers)
      const pkg = zimouPackage({
        ...input,
        order_id:    String(input.order_id),
        status_id:   1,
        status_name: 'EN PREPARATION',
      } as Partial<FakeZimouPackage>)
      state.packages.push(pkg)
      return json(201, {
        error: 0, order_id: pkg.order_id, message: 'Package created successfully',
        data: { id: pkg.id, uuid: pkg.uuid, tracking_code: pkg.tracking_code, status_id: 1, status_name: 'EN PREPARATION', histories: [] },
      })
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
