// Faux serveur ZR Express pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat vérifié manuellement :
//   POST /api/v1/parcels/search  → { items, totalCount }, items SANS orderedProducts
//   GET  /api/v1/parcels/{id}    → colis complet, avec orderedProducts
//   en-têtes X-Api-Key et X-Tenant exigés ; clé inconnue → 401 ;
//   filtre de recherche autre que externalId/eq ou trackingNumber/eq → 400.
// Une panne peut être programmée : statut HTTP, erreur réseau ou délai dépassé,
// avant traitement, ou APRÈS traitement (`afterProcessing` : la demande est
// appliquée chez ZR, mais la réponse est perdue — issue inconnue).
// Les colis créés par les opérations sont ajoutés à `parcels` avec l'externalId
// envoyé, donc retrouvables par /parcels/search (hypothèse : ZR indexe
// l'externalId fourni ; pour un échange, le colis retour porte le même).
//
// Opérations logistiques (formes du contrat vérifié manuellement) :
//   POST   /api/v1/parcels/exchange            → 201 { newParcelId, returnParcelId, … }
//   POST   /api/v1/parcels/refund              → 201 { id, trackingNumber, … } (forme supposée)
//   POST   /api/v1/parcels                     → 201 { id, trackingNumber, … }
//   POST   /api/v1/products/search             → 200 { items: [...] } (forme supposée)
//   GET    /api/v1/delivery-pricing/rates/{id} → 200 { homeDeliveryPrice, … } (forme supposée)
//   POST   /api/v1/webhooks/endpoints          → 201 { id }
//   GET    /api/v1/webhooks/endpoints/{id}/secret → 200 { key: 'whsec_…' } (forme supposée)
//   DELETE /api/v1/webhooks/endpoints/{id}     → 204

export const FAKE_SECRET = 'sk_zr_fake_' + 'x'.repeat(24)
export const FAKE_TENANT = '3f1c2b9e-6a4d-4e8f-9b2a-1c3d5e7f9a0b'

export interface FakeProduct {
  productId:   string
  productName: string
  productSku:  string | null
  quantity:    number
  unitPrice?:  number
  stockType?:  string
  dimensions?: { length: number; width: number; height: number }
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
  canBeReturned?:   boolean
  returnPrice?:     number
  deliveryPrice?:   number
  deliveryType?:    string
  weight?:          { weight: number }
  deliveryAddress?: {
    cityTerritoryId:     string | null
    districtTerritoryId: string | null
    street?:             string | null
    postalCode?:         string | null
    hubId?:              string | null
  }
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

export type FakeEndpoint =
  | 'search' | 'detail' | 'exchange' | 'refund' | 'create' | 'products' | 'rate'
  | 'webhook-create' | 'webhook-secret' | 'webhook-delete' | 'other'

export type FakeFailure = (
  | { kind: 'status'; status: number; on?: FakeEndpoint; body?: unknown }
  | { kind: 'network'; on?: FakeEndpoint }
  | { kind: 'hang'; on?: FakeEndpoint }
) & { afterProcessing?: boolean }

export const FAKE_WEBHOOK_SECRET = 'whsec_' + Buffer.from('fake-zr-webhook-signing-key-0001').toString('base64')

function endpointOf(method: string, path: string): FakeEndpoint {
  const p = path.replace(/^\/api\/v1/, '')
  if (method === 'POST' && p === '/parcels/search') return 'search'
  if (method === 'POST' && p === '/parcels/exchange') return 'exchange'
  if (method === 'POST' && p === '/parcels/refund') return 'refund'
  if (method === 'POST' && p === '/parcels') return 'create'
  if (method === 'GET' && /^\/parcels\/[^/]+$/.test(p)) return 'detail'
  if (method === 'POST' && p === '/products/search') return 'products'
  if (method === 'GET' && p.startsWith('/delivery-pricing/rates/')) return 'rate'
  if (method === 'POST' && p === '/webhooks/endpoints') return 'webhook-create'
  if (method === 'GET' && /^\/webhooks\/endpoints\/[^/]+\/secret$/.test(p)) return 'webhook-secret'
  if (method === 'DELETE' && /^\/webhooks\/endpoints\/[^/]+$/.test(p)) return 'webhook-delete'
  return 'other'
}

export interface FakeCall {
  method:  string
  path:    string
  headers: Record<string, string>
  body:    unknown
}

export interface FakeCatalogItem {
  id: string; name: string; sku: string; price: number
  dimensions?: { length: number; width: number; height: number }
}

export function createFakeZr() {
  const parcels: FakeParcel[] = []
  const calls: FakeCall[] = []
  const catalog: FakeCatalogItem[] = []
  const endpoints = new Map<string, { url: string; eventTypes: string[]; headers: Record<string, string> }>()
  let failure: FakeFailure | null = null
  let rateBody: unknown = { homeDeliveryPrice: 600, stopDeskPrice: 400 }
  let created = 0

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

    const endpoint = endpointOf(method, path)
    const failing  = failure && (!failure.on || failure.on === endpoint) ? failure : null
    const fail = (f: FakeFailure): Promise<Response> => {
      if (f.kind === 'network') return Promise.reject(new TypeError('fetch failed'))
      if (f.kind === 'hang') {
        return new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
      return Promise.resolve(json(f.status, f.body ?? { title: 'Erreur simulée' }))
    }
    if (failing && !failing.afterProcessing) return fail(failing)
    const res = route(url, method, path, headers, body, endpoint)
    return failing ? fail(failing) : res
  }

  function record(id: string, trackingNumber: string, externalId: unknown, isReturn: boolean) {
    if (typeof externalId !== 'string') return
    parcels.push(parcel({ id, trackingNumber, externalId, isReturn, deliveredAt: null, state: { name: 'commande_recue' } }))
  }

  function route(url: URL, method: string, path: string, headers: Record<string, string>, body: any, endpoint: FakeEndpoint): Response {
    if (url.origin !== 'https://api.zrexpress.app') return json(404, {})
    if (headers['x-api-key'] !== FAKE_SECRET) return json(401, { title: 'Unauthorized' })
    if (headers['x-tenant'] !== FAKE_TENANT) return json(403, { title: 'Forbidden' })

    if (method === 'POST' && path === '/api/v1/parcels/search') {
      const f = body?.advancedFilter
      if (!['externalId', 'trackingNumber'].includes(f?.field) || f?.operator !== 'eq' || typeof f?.value !== 'string') {
        return json(400, { title: 'Bad Request' })
      }
      // trackingNumber : insensible à la casse, comme l'API réelle (vérifié en déc. 2026).
      const matching = f.field === 'externalId'
        ? parcels.filter((p) => p.externalId === f.value)
        : parcels.filter((p) => p.trackingNumber?.toLowerCase() === f.value.toLowerCase())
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

    const nextId = () => `11111111-0000-4000-8000-${String(++created).padStart(12, '0')}`

    if (endpoint === 'exchange') {
      for (const k of ['originalParcelId', 'amount']) if (body?.[k] === undefined) return json(400, { errors: { [k]: ['required'] } })
      if (!body?.deliveryAddress?.cityTerritoryId || !body?.deliveryAddress?.districtTerritoryId || !body?.weight?.weight) {
        return json(400, { title: 'Validation', errors: { deliveryAddress: ['required'] } })
      }
      // Refus réel (déc. 2026) : nom du produit obligatoire, `errors` en tableau.
      if (!body.orderedProducts?.every((p: { productName?: string }) => p.productName)) {
        return json(400, {
          title: 'General.Validation', detail: 'One or more validation errors occurred',
          errors: [{ code: 'NotEmptyValidator', description: 'ProductName is required. [Index: 0]' }],
        })
      }
      const newParcelId = nextId()
      const returnParcelId = nextId()
      record(newParcelId, `NEW-${created}`, body.externalId, false)
      record(returnParcelId, `RET-${created}`, body.externalId, true)
      return json(201, {
        newParcelId, returnParcelId, originalParcelId: body.originalParcelId,
        newParcelTrackingNumber: `NEW-${created}`, returnParcelTrackingNumber: `RET-${created}`,
        newParcelExternalId: body.externalId ?? null, deliveryPrice: 600, returnPrice: 400, amount: body.amount,
      })
    }
    if (endpoint === 'refund') {
      const id = nextId()
      record(id, `RFD-${created}`, body?.externalId, true)
      return json(201, { id, trackingNumber: `RFD-${created}`, deliveryPrice: 0, returnPrice: 400, amount: body?.amount })
    }
    if (endpoint === 'create') {
      if (body?.stateId !== undefined || body?.hubStockId !== undefined) return json(400, { title: 'Invalid stateId' })
      const id = nextId()
      record(id, `SND-${created}`, body?.externalId, false)
      return json(201, { id, trackingNumber: `SND-${created}`, externalId: body?.externalId ?? null, deliveryPrice: 600, returnPrice: 400, amount: body?.amount })
    }
    if (endpoint === 'products') {
      const kw = String(body?.keyword ?? '').toLowerCase()
      return json(200, { items: catalog.filter((c) => c.name.toLowerCase().includes(kw)), totalCount: catalog.length })
    }
    if (endpoint === 'rate') return json(200, rateBody)
    if (endpoint === 'webhook-create') {
      const id = `ep_${nextId()}`
      endpoints.set(id, { url: body.url, eventTypes: body.eventTypes, headers: body.headers })
      return json(201, { id })
    }
    const ep = path.match(/^\/api\/v1\/webhooks\/endpoints\/([^/]+)(\/secret)?$/)
    if (endpoint === 'webhook-secret' && ep) {
      return endpoints.has(ep[1]) ? json(200, { key: FAKE_WEBHOOK_SECRET }) : json(404, {})
    }
    if (endpoint === 'webhook-delete' && ep) {
      if (!endpoints.delete(ep[1])) return json(404, {})
      return new Response(null, { status: 204 })
    }

    return json(404, {})
  }

  return {
    parcels,
    calls,
    catalog,
    endpoints,
    fetch: fetchImpl,
    fail(f: FakeFailure | null) { failure = f },
    setRate(b: unknown) { rateBody = b },
    callsTo(e: FakeEndpoint) { return calls.filter((c) => endpointOf(c.method, c.path) === e) },
  }
}
