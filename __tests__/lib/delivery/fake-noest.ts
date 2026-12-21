// Faux serveur NOEST Express pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat de docs/livraison/noest-api.md (section 0, test réel,
// prioritaire) :
//   base https://app.noest-dz.com/api/public/, `Authorization: Bearer <token>`
//   exigé (sinon HTTP 401 `{ "error": "Unauthenticated." }`) ;
//   GET  fees                → { tarifs: { return: { "16": {...} } } } (ne teste pas le GUID)
//   GET  desks               → objet indexé par "01A"… ; le champ `code` vaut "1A"
//   POST get/trackings/info  → { "<tracking>": { OrderInfo, activity } }, aucun
//                              colis : { message: "Trackings non trouvés" }
//   POST create/order        → { success: true, tracking, reference } ; `user_guid`
//                              exigé ; `station_code` = code de bureau ("1A"), sinon
//                              HTTP 200 { success: false, message: "Il faut choisir
//                              un code de station valide." } ; référence déjà
//                              utilisée : HTTP 200 { success: false, message:
//                              "Colis déja existant" }
//   POST valid/order         → { success: true } ; déjà validée : 422 already_validated
// Une réponse peut être programmée (statut, corps), ou un appel qui ne répond
// jamais (seul le signal l'interrompt).

export const FAKE_NOEST_TOKEN = 'noest_token_' + 'n'.repeat(40)
export const FAKE_NOEST_GUID  = 'GUID-libre-sans-format-42'

export interface FakeNoestActivity {
  event?:     string
  event_key?: string | null
  date:       string
}

export interface FakeNoestOrder {
  OrderInfo: Record<string, unknown> & { tracking: string; reference: string | null }
  activity:  FakeNoestActivity[]
}

let seq = 4_000_000
export function noestOrder(info: Partial<FakeNoestOrder['OrderInfo']> = {}, activity: FakeNoestActivity[] = []): FakeNoestOrder {
  const n = ++seq
  return {
    OrderInfo: {
      tracking:  `NST${n}`,
      reference: 'CMD-1',
      client:    'Ahmed Benali',
      phone:     '0555123456',
      phone_2:   null,
      adresse:   '12 rue des Oliviers',
      wilaya_id: 16,
      commune:   'Bir Mourad Raïs',
      montant:   '8900.00',
      produit:   'Nike Air Max 42',
      type_id:   1,
      stop_desk: 0,
      ...info,
    },
    activity,
  }
}

/** Bureaux : clés "01A" (jamais à envoyer), champ `code` "1A". */
export const FAKE_NOEST_DESKS: Record<string, Record<string, unknown>> = {
  '01A': { code: '1A',  name: 'Adrar',        commune: 'Adrar',        address: 'Centre', phones: {}, map: null },
  '16A': { code: '16A', name: 'Alger Centre', commune: 'Alger Centre', address: 'Centre', phones: {}, map: null },
  '16B': { code: '16B', name: 'Bab Ezzouar',  commune: 'Bab Ezzouar',  address: 'Centre', phones: {}, map: null },
}

export interface FakeNoestRequest {
  method:  string
  url:     URL
  headers: Headers
  body:    Record<string, unknown> | null
}

type Programmed = { status: number; body: unknown } | 'hang'

export function createFakeNoest() {
  const state = {
    orders:    [] as FakeNoestOrder[],
    created:   [] as Record<string, unknown>[],
    validated: [] as string[],
    requests:  [] as FakeNoestRequest[],
    desks:     FAKE_NOEST_DESKS,
    /** Prochaines réponses programmées, par chemin (après /api/public/). Consommées dans l'ordre. */
    next:      {} as Record<string, Programmed[]>,
    /** Appelé à chaque valid/order, avant la réponse. */
    onValidate: null as null | ((tracking: string) => void),
  }

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const hang = (signal: AbortSignal | null | undefined) =>
    new Promise<Response>((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort)
    })

  async function fetch(input: URL | string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(String(input))
    const headers = new Headers(init.headers)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
    state.requests.push({ method: init.method ?? 'GET', url, headers, body })

    if (url.origin !== 'https://app.noest-dz.com' || !url.pathname.startsWith('/api/public/')) {
      throw new TypeError('fetch failed')
    }
    const path = url.pathname.slice('/api/public/'.length)

    const programmed = state.next[path]?.shift()
    if (programmed === 'hang') return hang(init.signal)
    if (programmed) return json(programmed.status, programmed.body)

    if (headers.get('authorization') !== `Bearer ${FAKE_NOEST_TOKEN}`) {
      return json(401, { error: 'Unauthenticated.' })
    }

    switch (`${init.method ?? 'GET'} ${path}`) {
      case 'GET fees':
        return json(200, { tarifs: { return: { 16: { tarif_id: 1, wilaya_id: 16, tarif: '300', tarif_stopdesk: '300' } } } })
      case 'GET desks':
        return json(200, state.desks)
      case 'POST get/trackings/info': {
        const wanted = Array.isArray(body?.trackings) ? body.trackings as string[] : []
        const found = state.orders.filter((o) => wanted.includes(o.OrderInfo.tracking))
        if (found.length === 0) return json(200, { message: 'Trackings non trouvés' })
        return json(200, Object.fromEntries(found.map((o) => [o.OrderInfo.tracking, o])))
      }
      case 'POST create/order': {
        if (body?.user_guid !== FAKE_NOEST_GUID) return json(422, { message: 'user_guid invalide.' })
        if (body.stop_desk === 1) {
          const codes = Object.values(state.desks).map((d) => d.code)
          if (!codes.includes(body.station_code)) {
            return json(200, { success: false, message: 'Il faut choisir un code de station valide.' })
          }
        }
        if (state.created.some((c) => c.reference === body.reference)
          || state.orders.some((o) => o.OrderInfo.reference === body.reference)) {
          return json(200, { success: false, message: 'Colis déja existant' })
        }
        state.created.push(body)
        const fields = Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'user_guid'))
        const order = noestOrder({}, [{ event: 'Commande créée', event_key: 'upload', date: '2026-12-15 10:00:00' }])
        Object.assign(order.OrderInfo, fields, { tracking: order.OrderInfo.tracking })
        state.orders.push(order)
        return json(200, { success: true, tracking: order.OrderInfo.tracking, reference: body.reference })
      }
      case 'POST valid/order': {
        if (body?.user_guid !== FAKE_NOEST_GUID) return json(422, { message: 'user_guid invalide.' })
        const tracking = String(body.tracking)
        state.onValidate?.(tracking)
        if (state.validated.includes(tracking)) {
          return json(422, { success: false, code: 'already_validated', message: 'Commande déjà validée' })
        }
        state.validated.push(tracking)
        return json(200, { success: true })
      }
      default:
        return json(404, { message: 'Not Found' })
    }
  }

  /** Programme les prochaines réponses d'un chemin (ex. `create/order`). */
  const program = (path: string, ...responses: Programmed[]) => {
    state.next[path] = [...(state.next[path] ?? []), ...responses]
  }

  return { state, fetch, program }
}
