// Faux serveur Maystro Delivery pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat de docs/livraison/maystro-api.md :
//   base https://orders-management.maystro-delivery.com/, en-tête `X-API-KEY`
//   (sinon 401), barre oblique finale obligatoire, permissions par clé (403) ;
//   GET  api/orders/                     → liste paginée, filtre display_id_or_external_id
//   GET  api/orders/{uuid}/              → détail ; inconnue : 404
//   GET  api/orders/history-order/{uuid}/ → parcours, plus récent d'abord ; inconnue : []
//   GET  api/base/wilayas/, communes/, delivery-options/, pickup-points/
//   GET  api/stock/products/             → liste paginée
//   POST api/orders/, api/create-exchange/, api/refunds/ → 201, ou 400 sous les
//     formes documentées. Une commande : échangée ou remboursée une seule fois.
// La forme de la liste et du détail n'est pas documentée : hypothèse du code.
// Une réponse peut être programmée (statut, corps), ou un appel qui ne répond
// jamais (seul le signal l'interrompt).

export const FAKE_MAYSTRO_KEY = 'ak_4321_' + 'm'.repeat(40)
const ORIGIN = 'https://orders-management.maystro-delivery.com'

export interface FakeMaystroStep { status: number; created_at: string; comment: null; agent: null }
export type FakeMaystroOrder = Record<string, unknown> & {
  id: string; display_id: string; external_id: string | null; status: number; is_exchange: boolean; is_refund: boolean
  exchanged_for_order: string | null; refunded_for_order: string | null
}

let seq = 0
const uuid = (n: number) => `3f6c1a2e-8b4d-4c7a-9e21-${String(n).padStart(12, '0')}`
export const mstep = (status: number, created_at: string): FakeMaystroStep => ({ status, created_at, comment: null, agent: null })

export const SHOES = 'c2a7e9f1-4b3d-4e8a-a6c5-000000000001'
export const MUG   = 'c2a7e9f1-4b3d-4e8a-a6c5-000000000002'
export const LAMP  = 'c2a7e9f1-4b3d-4e8a-a6c5-000000000003'

/** Commande livrée à domicile, à Ben Aknoun (Alger), sauf indication contraire. */
export function maystroOrder(o: Partial<FakeMaystroOrder> = {}): FakeMaystroOrder {
  const n = ++seq
  return {
    id:                  uuid(n),
    display_id:          String(172316976800000 + n),
    external_id:         'CMD-1',
    status:              41,
    customer_name:       'Ahmed Benali',
    customer_phone:      '0555123456',
    customer_phone2:     null,
    destination_text:    '12 rue des Oliviers',
    commune:             'Ben Aknoun',
    commune_id:          '575',
    wilaya:              'Alger',
    wilaya_id:           '16',
    delivery_type:       1,
    total_price:         '8900.00',
    details:             [{ product: SHOES, description: 'Nike Air Max 42', quantity: 1, is_exchange: false, is_refund: false, defective: false }],
    delivered_at:        '2026-12-06T15:00:00.512000+01:00',
    is_exchange:         false,
    is_refund:           false,
    exchanged_for_order: null,
    refunded_for_order:  null,
    store:               { name: 'Ma Boutique', stock_managed: false },
    ...o,
  }
}

export interface FakeMaystroRequest { method: string; url: URL; headers: Headers; body: unknown }
type Programmed = { status: number; body: unknown } | 'hang'

const SCOPES: ReadonlyArray<[RegExp, string]> = [
  [/^POST api\/orders\/$/, 'order_create'],
  [/^GET api\/orders\/$/, 'order_list'],
  [/^GET api\/orders\/history-order\//, 'order_history_get'],
  [/^GET api\/orders\//, 'order_get'],
  [/^POST api\/create-exchange\//, 'exchange_create'],
  [/^POST api\/refunds\//, 'refund_create'],
  [/^GET api\/stock\/products\//, 'product_list'],
  [/^GET api\/base\/wilayas\//, 'wilaya_list'],
  [/^GET api\/base\/communes\//, 'commune_list'],
  [/^GET api\/base\/pickup-points\//, 'pickup_point_list'],
  [/^GET api\/base\/delivery-options\//, 'delivery_options_get'],
]

export function createFakeMaystro() {
  const state = {
    /** Permissions absentes de la clé. */
    missing:   new Set<string>(),
    balance:   50_000,
    wilayas:   [
      { display_id: 16, name_lt: 'Alger', center_commune: 554 },
      { display_id: 31, name_lt: 'Oran', center_commune: 1020 },
    ],
    communes:  [
      { id: 575, wilaya: 16, name: 'Ben Aknoun' },
      { id: 554, wilaya: 16, name: 'Alger Centre' },
      { id: 580, wilaya: 16, name: 'Hydra' },
      { id: 1020, wilaya: 31, name: 'Oran' },
    ],
    /** Tarifs par commune ; absent : aucun tarif. */
    prices:    { 575: { home: 400 }, 580: { home: 450 }, 554: { home: 400, stopdesk: 300 }, 1020: { home: 700, stopdesk: 600 } } as
      Record<number, { home?: number; stopdesk?: number }>,
    desks:     [
      { id: 2, name_lt: 'Alger - Stop desk Maystro', commune: 554, delivery_type: 2, active: true, wilaya: 16 },
      { id: 3, name_lt: 'Oran - Stop desk Maystro', commune: 1020, delivery_type: 2, active: true, wilaya: 31 },
    ],
    products:  [
      { id: SHOES, logistical_description: 'Nike Air Max 42', product_id: 'SKU-42', deleted: false },
      { id: LAMP, logistical_description: 'Lampe de bureau', product_id: null, deleted: false },
      { id: MUG, logistical_description: 'Lampe supprimée', product_id: null, deleted: true },
    ],
    orders:    [] as FakeMaystroOrder[],
    histories: {} as Record<string, FakeMaystroStep[]>,
    /** Le filtre de la liste est ignoré : toutes les commandes sont rendues. */
    ignoreFilter: false,
    requests:  [] as FakeMaystroRequest[],
    /** Prochaines réponses programmées, par « MÉTHODE chemin ». Consommées dans l'ordre. */
    next:      {} as Record<string, Programmed[]>,
  }

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const hang = (signal: AbortSignal | null | undefined) =>
    new Promise<Response>((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort)
    })

  const page = (rows: unknown[], url: URL) => {
    const size = Number(url.searchParams.get('page_size') ?? 20)
    const n    = Number(url.searchParams.get('page') ?? 1)
    return json(200, {
      count: rows.length,
      next:  n * size < rows.length ? `${url.origin}${url.pathname}?page=${n + 1}` : null,
      previous: null,
      results: rows.slice((n - 1) * size, n * size),
    })
  }

  /** Ajoute une commande et son parcours (par défaut : créée, expédiée, livrée). */
  function add(o: Partial<FakeMaystroOrder> = {}, history?: FakeMaystroStep[]): FakeMaystroOrder {
    const order = maystroOrder(o)
    state.orders.push(order)
    state.histories[order.id] = history ?? [
      mstep(41, '2026-12-06T15:00:00.512000+01:00'),
      mstep(31, '2026-12-06T09:00:00.100000+01:00'),
      mstep(4,  '2026-12-01T10:00:00.000000+01:00'),
    ]
    return order
  }

  /** Contrôles communs des créations ; null : accepté. */
  function orderError(body: Record<string, unknown>, paid: number): { detail: string; code: number } | null {
    if (!body.destination_text) return { detail: 'destination_text is missing', code: 20 }
    if (!body.customer_name || !body.customer_phone) return { detail: 'missing customer information(customer_name/customer_phone)', code: 30 }
    const commune = state.communes.find((c) => c.id === body.commune)
    if (!commune) return { detail: 'wilaya or commune do not exist or they were not defined', code: 40 }
    const price = state.prices[commune.id]?.[body.delivery_type === 2 ? 'stopdesk' : 'home']
    if (body.delivery_type === 2 && !state.desks.some((d) => d.commune === commune.id)) return { detail: 'stop desk not available', code: 45 }
    if (price === undefined) return { detail: 'no pricing', code: 70 }
    if (price - paid > state.balance) return { detail: 'price below delivery price', code: 10 }
    return null
  }

  function createOrder(body: Record<string, unknown>, o: Partial<FakeMaystroOrder>): { order: FakeMaystroOrder; fee: number } {
    const commune = state.communes.find((c) => c.id === body.commune)!
    const order = add({
      external_id: (body.external_id as string) ?? null, customer_name: body.customer_name, customer_phone: body.customer_phone,
      destination_text: body.destination_text, commune: commune.name, commune_id: String(commune.id), wilaya_id: String(commune.wilaya),
      delivery_type: body.delivery_type, details: body.details, delivered_at: null, ...o,
    }, [mstep(o.status!, '2026-12-20T10:00:00.000000+01:00')])
    return { order, fee: state.prices[commune.id]?.[body.delivery_type === 2 ? 'stopdesk' : 'home'] ?? 0 }
  }

  async function fetch(input: URL | string, init: RequestInit = {}): Promise<Response> {
    const url     = new URL(String(input))
    const method  = init.method ?? 'GET'
    const headers = new Headers(init.headers)
    const body    = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
    state.requests.push({ method, url, headers, body: typeof init.body === 'string' ? body : null })
    if (url.origin !== ORIGIN || !url.pathname.endsWith('/')) throw new TypeError('fetch failed')
    const path  = url.pathname.slice(1)
    const route = `${method} ${path}`

    const programmed = state.next[route]?.shift()
    if (programmed === 'hang') return hang(init.signal)
    if (programmed) return json(programmed.status, programmed.body)
    if (headers.get('x-api-key') !== FAKE_MAYSTRO_KEY) return json(401, { detail: 'Invalid API key.' })
    const scope = SCOPES.find(([re]) => re.test(route))?.[1]
    if (scope && state.missing.has(scope)) {
      return json(403, { detail: 'Your API key does not have the required scope to access this endpoint.' })
    }

    const commune = Number(url.searchParams.get('commune'))
    switch (route) {
      case 'GET api/orders/': {
        const q = url.searchParams.get('display_id_or_external_id')
        return page(state.orders.filter((o) => !q || state.ignoreFilter || o.display_id === q || o.external_id === q), url)
      }
      case 'GET api/base/wilayas/':  return json(200, state.wilayas)
      case 'GET api/base/communes/': return json(200, state.communes.filter((c) => c.wilaya === Number(url.searchParams.get('wilaya'))))
      case 'GET api/base/delivery-options/': {
        if (!state.communes.some((c) => c.id === commune)) return json(404, { detail: 'Commune not found', status_code: 404 })
        const p = state.prices[commune] ?? {}
        return json(200, [
          ...(p.home !== undefined ? [{ type: 'home', name: 'Home', price: p.home, min_total_price: p.home }] : []),
          ...(p.stopdesk !== undefined ? [{ type: 'stopdesk', name: 'Stop-Desk', price: p.stopdesk, min_total_price: p.stopdesk }] : []),
        ])
      }
      case 'GET api/base/pickup-points/':
        if (!state.communes.some((c) => c.id === commune)) return json(404, { error: 'Commune not found' })
        return json(200, state.desks.filter((d) => d.commune === commune))
      case 'GET api/stock/products/': {
        const q = (url.searchParams.get('logistical_description') ?? '').toLowerCase()
        return page(state.products.filter((p) => p.logistical_description.toLowerCase().includes(q)), url)
      }
      case 'POST api/orders/': {
        const error = orderError(body, Number(body.total_price))
        if (error) return json(400, { errors: [error] })
        const { order, fee } = createOrder(body, { status: 4 })
        return json(201, { id: order.id, external_id: order.external_id, tracking: order.display_id, success: true, delivery_price: fee, warehouse: 'ALG', errors: [] })
      }
      case 'POST api/create-exchange/': {
        const old = state.orders.find((o) => o.id === body.old_order)
        if (!old || old.status !== 41) return json(400, { non_field_errors: ["You can't exchange an order that is not delivered yet."] })
        if (old.exchanged_for_order || old.refunded_for_order) return json(400, { non_field_errors: ['This order has already been refunded or exchanged.'] })
        const error = orderError(body, Number(body.product_price))
        if (error) return json(400, { errors: [error] })
        const { order, fee } = createOrder(body, { status: 4, is_exchange: true })
        old.exchanged_for_order = order.id
        return json(201, { ...order, price: fee, product_price: String(body.product_price) })
      }
      case 'POST api/refunds/': {
        const old = state.orders.find((o) => o.id === body.old_order)
        if (!old || old.exchanged_for_order || old.refunded_for_order) return json(400, ['This order has already been refunded or exchanged.'])
        if (Number(body.product_price) > state.balance) return json(400, [{ detail: 'insufficient balance', code: '10' }])
        const error = orderError(body, Infinity)
        if (error) return json(400, [{ ...error, code: String(error.code) }])
        const { order, fee } = createOrder(body, { status: 15, is_refund: true })
        old.refunded_for_order = order.id
        return json(201, { id: order.id, external_id: order.external_id, tracking: order.display_id, success: true, delivery_price: fee, warehouse: 'ALG', errors: [] })
      }
    }
    const history = /^GET api\/orders\/history-order\/([0-9a-f-]{36})\/$/.exec(route)
    if (history) return json(200, state.histories[history[1]] ?? [])
    const detail = /^GET api\/orders\/([0-9a-f-]{36})\/$/.exec(route)
    if (detail) {
      const order = state.orders.find((o) => o.id === detail[1])
      return order ? json(200, order) : json(404, { detail: 'No Order matches the given query.' })
    }
    return json(404, { detail: 'Not found.' })
  }

  /** Programme les prochaines réponses d'une route (ex. `POST api/orders/`). */
  const program = (route: string, ...responses: Programmed[]) => {
    state.next[route] = [...(state.next[route] ?? []), ...responses]
  }

  /** Nouveau statut d'une commande, ajouté en tête du parcours. */
  const advance = (id: string, status: number, at: string) => {
    state.orders.find((o) => o.id === id)!.status = status
    state.histories[id].unshift(mstep(status, at))
  }

  return { state, fetch, program, add, advance }
}
