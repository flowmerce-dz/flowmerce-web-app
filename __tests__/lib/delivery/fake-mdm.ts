// Faux serveur MDM Express pour les tests : remplace `fetch`, jamais le réseau.
// Aucune clé, aucun ID de boutique ou de colis réel : toutes les valeurs sont
// inventées.
//
// Reproduit le contrat de docs/livraison/mdm-api.md (spec officielle) :
//   base https://api.mdm.express, en-tête `x-api-key` exigé (sinon HTTP 401) ;
//   erreurs `{ method, path, status, correlationId, error: { code, message } }` ;
//   permission retirée : HTTP 403 `AUTH.AUTHORIZATION.NOT_ENOUGH_PERMISSIONS` ;
//   POST /api/stores/search                           → { pagination, list }
//   GET  /api/v2/shipping/parcels/{trackingId}        → colis, ou 404
//   POST /api/v2/shipping/parcels/{trackingId}/exchange → { exchangeId, deliveryId }
//   POST /api/v2/shipping/parcels/{trackingId}/refund   → { refundId } ; le colis
//        d'origine passe en `refunded-partially` (vu sur un compte réel)
//   POST /api/v2/shipping/parcels                     → { trackingId, orderId }
//   POST /api/v2/shipping/parcels/calculate-fees      → { fees, pricing }
//   GET  /api/v2/shipping/companies/offices           → { list }
// Une réponse peut être programmée (statut, corps), ou un appel qui ne répond
// jamais (seul le signal l'interrompt).

export const FAKE_MDM_KEY   = 'mdm_test_key_' + 'm'.repeat(40)
export const FAKE_MDM_STORE = 'STR-TESTDZ01'
export const FAKE_MDM_STATE = 'STATE-16'
export const FAKE_MDM_CITY  = 'CITY-16-01'

export interface FakeMdmHistory { status: string; date: string }

export interface FakeMdmProduct { trackingId: string; name: string; quantity: number; price?: number | null }

export type FakeMdmParcel = Record<string, unknown> & {
  trackingId:    string
  type:          string
  status:        string
  archived:      boolean
  statusHistory: Array<Record<string, unknown>>
  products:      FakeMdmProduct[]
  store:         { trackingId: string; name: string; logoId: null } | null
}

const historyItem = (h: FakeMdmHistory) => ({
  date: h.date, createdAt: h.date, notes: null, status: h.status,
  responsible: { trackingId: 'USR-TEST', firstName: 'Agent', lastName: 'Test', phones: [], pictureId: null }, meta: null,
})

let seq = 7_000
/** Colis de test (champs de la spec utilisés par Flowmerce, valeurs inventées). */
export function mdmParcel(
  over: Partial<Omit<FakeMdmParcel, 'statusHistory'>> & { history?: FakeMdmHistory[] } = {},
): FakeMdmParcel {
  const n = ++seq
  const { history = [{ status: 'delivered', date: '2026-12-06T14:00:00.000Z' }], ...rest } = over
  return {
    trackingId:      `DLV-TEST${n}`,
    orderId:         `ORD-TEST${n}`,
    company:         'transporteur-a',
    type:            'delivery',
    subType:         'normal',
    client:          { firstName: 'Ahmed', lastName: 'Benali', phone: '(+213)555123456', phone2: null },
    destinationAddress: {
      cityId: FAKE_MDM_CITY, cityCode: '1601', cityName: 'Alger Centre', stateId: FAKE_MDM_STATE, stateCode: '16',
      stateName: 'Alger', countryId: 'DZA', countryCode: 'DZ', countryName: 'Algérie', streetAddress: '12 rue des Oliviers',
    },
    isFulfilledByUs: true,
    isShippingFree:  false,
    isStopDesk:      false,
    stopDeskId:      null,
    notes:           null,
    archived:        false,
    createdAt:       '2026-12-01T09:00:00.000Z',
    updatedAt:       history.at(-1)?.date ?? '2026-12-01T09:00:00.000Z',
    statusDate:      history.at(-1)?.date ?? '2026-12-01T09:00:00.000Z',
    status:          history.at(-1)?.status ?? 'preparing',
    parentParcelId:  null,
    country:         { id: 'DZA', name: 'Algérie', code: 'DZ' },
    store:           { trackingId: FAKE_MDM_STORE, name: 'Boutique Test', logoId: null },
    products:        [{ trackingId: 'PRD-TEST1', name: 'Nike Air Max 42', quantity: 1, price: 8900 }],
    flags:           { canExchange: true, canRefund: true, canCancelRefund: false },
    ...rest,
    statusHistory:   history.map(historyItem),
  }
}

export interface FakeMdmStore {
  trackingId: string
  name:       string
  status:     string
  disabled:   boolean
  country:    { id: string; name: string; code: string }
}

export const FAKE_MDM_STORES: FakeMdmStore[] = [
  { trackingId: 'STR-TESTLY01', name: 'Boutique Libye', status: 'active', disabled: false, country: { id: 'LBY', name: 'Libye', code: 'LY' } },
  // Statut `inactive` mais non désactivée : acceptée (vu sur un compte réel).
  { trackingId: FAKE_MDM_STORE, name: 'Boutique Test', status: 'inactive', disabled: false, country: { id: 'DZA', name: 'Algérie', code: 'DZ' } },
  { trackingId: 'STR-TESTOFF1', name: 'Boutique Fermée', status: 'active', disabled: true, country: { id: 'DZA', name: 'Algérie', code: 'DZ' } },
]

export const FAKE_MDM_OFFICES = [
  { id: 'OFC-TEST-A', name: 'Bureau Alger Centre', enabled: true,  stateId: FAKE_MDM_STATE, city: 'Alger Centre', company: 'transporteur-a' },
  { id: 'OFC-TEST-B', name: 'Bureau Bab Ezzouar',  enabled: true,  stateId: FAKE_MDM_STATE, city: 'Bab Ezzouar',  company: 'transporteur-a' },
  { id: 'OFC-TEST-C', name: 'Bureau fermé',        enabled: false, stateId: FAKE_MDM_STATE, city: 'Kouba',        company: 'transporteur-a' },
  { id: 'OFC-TEST-D', name: 'Bureau autre société', enabled: true, stateId: FAKE_MDM_STATE, city: 'Hydra',        company: 'transporteur-b' },
  { id: 'OFC-TEST-E', name: 'Bureau Oran',         enabled: true,  stateId: 'STATE-31',     city: 'Oran',         company: 'transporteur-a' },
]

export interface FakeMdmRequest {
  method:  string
  url:     URL
  headers: Headers
  body:    Record<string, unknown> | null
}

type Programmed = { status: number; body: unknown; headers?: Record<string, string> } | 'hang'

export function mdmError(status: number, code: string, message: string) {
  return { method: 'GET', path: '/api', status, correlationId: 'corr-test', error: { code, message } }
}

export function createFakeMdm() {
  const state = {
    parcels:   [] as FakeMdmParcel[],
    stores:    [...FAKE_MDM_STORES],
    offices:   [...FAKE_MDM_OFFICES],
    exchanges: [] as Array<{ origin: string; body: Record<string, unknown> }>,
    refunds:   [] as Array<{ origin: string; body: Record<string, unknown> }>,
    created:   [] as Record<string, unknown>[],
    requests:  [] as FakeMdmRequest[],
    /** Chemins refusés en 403 « permission manquante ». */
    forbidden: new Set<string>(),
    /** Prochaines réponses programmées, par « MÉTHODE chemin ». Consommées dans l'ordre. */
    next:      {} as Record<string, Programmed[]>,
  }

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

  const hang = (signal: AbortSignal | null | undefined) =>
    new Promise<Response>((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort)
    })

  const find = (id: string) => state.parcels.find((p) => p.trackingId === id)

  function addParcel(type: string, status: string, over: Partial<FakeMdmParcel>, prefix: string): FakeMdmParcel {
    const p = mdmParcel({ type, history: [{ status, date: '2026-12-16T09:00:00.000Z' }], ...over })
    p.trackingId = `${prefix}-${p.trackingId.slice(4)}`
    state.parcels.push(p)
    return p
  }

  async function fetch(input: URL | string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(String(input))
    const headers = new Headers(init.headers)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
    const method = init.method ?? 'GET'
    state.requests.push({ method, url, headers, body })

    if (url.origin !== 'https://api.mdm.express' || !url.pathname.startsWith('/api/')) throw new TypeError('fetch failed')
    const route = `${method} ${url.pathname}`

    const programmed = state.next[route]?.shift()
    if (programmed === 'hang') return hang(init.signal)
    if (programmed) return json(programmed.status, programmed.body, programmed.headers)

    if (headers.get('x-api-key') !== FAKE_MDM_KEY) return json(401, mdmError(401, 'AUTH.INVALID_TOKEN', 'Invalid token'))
    if ([...state.forbidden].some((f) => route.startsWith(f))) {
      return json(403, mdmError(403, 'AUTH.AUTHORIZATION.NOT_ENOUGH_PERMISSIONS', 'Not enough permissions'))
    }

    if (route === 'POST /api/stores/search') {
      const pagination = (body?.pagination ?? {}) as { page?: number; perPage?: number }
      const page = pagination.page ?? 1
      const perPage = pagination.perPage ?? 20
      const list = state.stores.slice((page - 1) * perPage, page * perPage)
      const hasMore = page * perPage < state.stores.length
      return json(200, { pagination: { page, perPage, total: state.stores.length, hasMore }, list })
    }
    if (route === 'POST /api/v2/shipping/parcels/calculate-fees') {
      const isStopDesk = body?.isStopDesk === true
      return json(200, {
        fees:    { zoneId: null, subZoneId: null, shipping: isStopDesk ? 400 : 600, return: 0, partialReturn: 0, refund: 0, exchange: 0, overweight: 0, deliveryTotal: isStopDesk ? 400 : 600 },
        pricing: { productsPrice: 0, declaredValue: 0, totalToPayFromClient: 0, totalToPayToClient: 0, customDeliveryFee: null },
        minDeliveryDays: 1, maxDeliveryDays: 3,
      })
    }
    if (route === 'GET /api/v2/shipping/companies/offices') {
      const stateId = url.searchParams.get('stateId')
      const list = state.offices
        .filter((o) => !stateId || o.stateId === stateId)
        .map((o) => ({
          id: o.id, name: o.name, email: null, phones: [], enabled: o.enabled,
          address: { cityId: 'CITY-X', cityCode: '', cityName: o.city, stateId: o.stateId, stateCode: '', stateName: '', countryId: 'DZA', countryCode: 'DZ', countryName: 'Algérie', streetAddress: 'Centre' },
          company: { name: o.company, previewName: o.company, supportsStopdesk: true },
        }))
      return json(200, { list })
    }
    if (route === 'POST /api/v2/shipping/parcels') {
      state.created.push(body!)
      const p = addParcel('delivery', 'preparing', { products: body!.products as FakeMdmProduct[] }, 'DLV')
      return json(200, { trackingId: p.trackingId, orderId: p.orderId, posPaymentId: null, posPaymentLink: null })
    }

    const m = url.pathname.match(/^\/api\/v2\/shipping\/parcels\/([^/]+)(?:\/(exchange|refund))?$/)
    if (m) {
      const id = decodeURIComponent(m[1])
      const parcel = find(id)
      if (!parcel) return json(404, mdmError(404, 'PARCEL.NOT_FOUND', 'Parcel not found'))
      if (method === 'GET' && !m[2]) return json(200, parcel)
      if (method === 'POST' && m[2] === 'exchange') {
        state.exchanges.push({ origin: id, body: body! })
        const ret = addParcel('exchange', 'exchange-pending', { parentParcelId: id }, 'EXC')
        const out = addParcel('delivery', 'preparing', { parentParcelId: id }, 'DLV')
        return json(200, { exchangeId: ret.trackingId, deliveryId: out.trackingId, exchangePosPaymentId: null, exchangePosPaymentLink: null, deliveryPosPaymentId: null, deliveryPosPaymentLink: null })
      }
      if (method === 'POST' && m[2] === 'refund') {
        state.refunds.push({ origin: id, body: body! })
        const ref = addParcel('refund', 'refund-pending', { parentParcelId: id }, 'REF')
        parcel.status = 'refunded-partially'
        parcel.statusHistory.push(historyItem({ status: 'refunded-partially', date: '2026-12-16T09:00:00.000Z' }))
        return json(200, { refundId: ref.trackingId })
      }
    }
    return json(404, mdmError(404, 'ROUTE.NOT_FOUND', 'Not found'))
  }

  /** Programme les prochaines réponses d'une route (« POST /api/… »). */
  const program = (route: string, ...responses: Programmed[]) => {
    state.next[route] = [...(state.next[route] ?? []), ...responses]
  }

  return { state, fetch, program, find }
}
