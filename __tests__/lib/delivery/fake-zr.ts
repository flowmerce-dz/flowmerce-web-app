// Faux serveur ZR Express pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat vérifié manuellement :
//   POST /api/v1/parcels/search  → { items, totalCount }, items SANS orderedProducts
//   GET  /api/v1/parcels/{id}    → colis complet, avec orderedProducts
//   en-têtes X-Api-Key et X-Tenant exigés ; clé inconnue → 401 ;
//   filtre de recherche autre que externalId/eq → 400.
// Une panne peut être programmée : statut HTTP, erreur réseau ou délai dépassé.

export const FAKE_SECRET = 'sk_zr_fake_' + 'x'.repeat(24)
export const FAKE_TENANT = '3f1c2b9e-6a4d-4e8f-9b2a-1c3d5e7f9a0b'

export interface FakeProduct {
  productId:   string
  productName: string
  productSku:  string | null
  quantity:    number
}

export interface FakeParcel {
  id:               string
  trackingNumber:   string
  externalId:       string
  type:             string
  isReturn:         boolean
  deliveredAt:      string | null
  returnedAt:       string | null
  markedAsReturnAt: string | null
  state:            { name: string }
  customer:         { name: string; phone: { number1: string | null; number2: string | null; number3: string | null } }
  productsStockType: string
  orderedProducts:  FakeProduct[]
}

let seq = 0

export function parcel(overrides: Partial<FakeParcel> = {}): FakeParcel {
  seq += 1
  return {
    id:               `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    trackingNumber:   `ZR${String(seq).padStart(8, '0')}`,
    externalId:       'ALM-2026-000250',
    type:             'standard',
    isReturn:         false,
    // Format réel de ZR : sans fuseau horaire, 7 décimales.
    deliveredAt:      '2026-12-02T09:30:00.1234567',
    returnedAt:       null,
    markedAsReturnAt: null,
    state:            { name: 'delivered' },
    customer:         { name: 'Client Réel', phone: { number1: '+213555123456', number2: null, number3: null } },
    productsStockType: 'local',
    orderedProducts:  [{ productId: 'p1', productName: 'Nike Air Max', productSku: 'NK-AM-42', quantity: 1 }],
    ...overrides,
  }
}

export type FakeFailure =
  | { kind: 'status'; status: number; on?: 'search' | 'detail' }
  | { kind: 'network'; on?: 'search' | 'detail' }
  | { kind: 'hang'; on?: 'search' | 'detail' }

export interface FakeCall {
  method:  string
  path:    string
  headers: Record<string, string>
  body:    unknown
}

export function createFakeZr() {
  const parcels: FakeParcel[] = []
  const calls: FakeCall[] = []
  let failure: FakeFailure | null = null

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  async function fetchImpl(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    const url     = new URL(String(input))
    const method  = (init.method ?? 'GET').toUpperCase()
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    const body    = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    const path    = url.pathname
    calls.push({ method, path, headers, body })

    const signal = init.signal ?? undefined
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')

    const endpoint = path.endsWith('/parcels/search') ? 'search' : 'detail'
    if (failure && (!failure.on || failure.on === endpoint)) {
      if (failure.kind === 'network') throw new TypeError('fetch failed')
      if (failure.kind === 'hang') {
        return new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
      return json(failure.status, { title: 'Erreur simulée' })
    }

    if (url.origin !== 'https://api.zrexpress.app') return json(404, {})
    if (headers['x-api-key'] !== FAKE_SECRET) return json(401, { title: 'Unauthorized' })
    if (headers['x-tenant'] !== FAKE_TENANT) return json(403, { title: 'Forbidden' })

    if (method === 'POST' && path === '/api/v1/parcels/search') {
      const f = body?.advancedFilter
      if (f?.field !== 'externalId' || f?.operator !== 'eq' || typeof f?.value !== 'string') {
        return json(400, { title: 'Bad Request' })
      }
      const matching = parcels.filter((p) => p.externalId === f.value)
      const pageSize = body.pageSize ?? 10
      // Comme ZR : la recherche ne renvoie pas les produits commandés.
      const items = matching.slice(0, pageSize).map((p) => {
        const rest: Partial<FakeParcel> = { ...p }
        delete rest.orderedProducts
        return rest
      })
      return json(200, { items, totalCount: matching.length })
    }

    const m = path.match(/^\/api\/v1\/parcels\/([^/]+)$/)
    if (method === 'GET' && m) {
      const found = parcels.find((p) => p.id === decodeURIComponent(m[1]))
      return found ? json(200, found) : json(404, { title: 'Not Found' })
    }

    return json(404, {})
  }

  return {
    parcels,
    calls,
    fetch: fetchImpl,
    fail(f: FakeFailure | null) { failure = f },
  }
}
