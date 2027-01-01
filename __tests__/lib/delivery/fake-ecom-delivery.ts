// Faux serveur E-com Delivery pour les tests : remplace `fetch`, jamais le réseau.
//
// Reproduit le contrat de docs/livraison/ecom-delivery-api.md (doc v2.156) :
//   base https://ecom-dz.com/api_v2/, en-têtes `X-API-Key` et `X-API-Token`
//   (sinon HTTP 401 `{ error: { code: 'api_non_autorise', message } }`) ;
//   GET  test               → { id_fournisseur, nom_fournisseur, stock, colis_0da }
//   GET  tarifs             → { wilayas: [{ wilaya, domicile, stopdesk, annuler }] }
//   GET  stopdesks, communes?id_wilaya=
//   GET  colis/{tracking}   → détail + historique ; inconnu : 404 `colis_introuvable`
//   POST colis/statuts      → { id_externes: [{ id_externe, trouve, colis }] }
//   POST colis/historique   → { resultats: [{ tracking, trouve, historique }] }
//   POST colis              → HTTP 201 MÊME SI LA LIGNE EST REFUSÉE (`ok: false`) ;
//                             champ inconnu : 422. `id_externe` n'est pas unique.
// Une réponse peut être programmée (statut, corps), ou un appel qui ne répond
// jamais (seul le signal l'interrompt).

export const FAKE_ECOM_KEY   = 'ecom_key_' + 'k'.repeat(24)
export const FAKE_ECOM_TOKEN = 'ecom_token_' + 't'.repeat(40)

export interface FakeEcomStep { date: string; ville?: number; situation: string; commentaire?: string }
export type FakeEcomParcel = Record<string, unknown> & {
  tracking: string; id_externe: string | null; situation: string | null; etat_logistique: string | null; historique: FakeEcomStep[]
}

let seq = 1000
export const step = (situation: string, date: string): FakeEcomStep => ({ date, ville: 16, situation, commentaire: '' })

/** Colis livré à domicile, à Alger, sauf indication contraire. */
export function ecomParcel(o: Partial<FakeEcomParcel> = {}): FakeEcomParcel {
  return {
    tracking:        `ECB${++seq}`,
    date_creation:   '2026-12-01 09:00:00+00:00',
    situation:       'Livrée',
    etat_logistique: 'Au Bureau',
    nom_complet:     'Ahmed Benali',
    mobile:          '0555123456',
    commune:         'Alger Centre',
    id_wilaya:       16,
    article:         'Nike Air Max 42',
    quantite:        1,
    total:           8900,
    stopdesk:        0,
    code_stopdesk:   null,
    nom_stopdesk:    null,
    id_externe:      'CMD-1',
    historique:      [step('En Préparation', '2026-12-01 09:00:00+00:00'), step('Livrée', '2026-12-06 14:00:00+00:00')],
    ...o,
  }
}

export interface FakeEcomRequest { method: string; url: URL; headers: Headers; body: unknown }
type Programmed = { status: number; body: unknown } | 'hang'

const CREATE_FIELDS = new Set([
  'nom_complet', 'mobile_1', 'mobile_2', 'id_wilaya', 'commune', 'code_stopdesk', 'article', 'ref_article', 'adresse',
  'quantite', 'total', 'stopdesk', 'echange', 'note_fournisseur', 'id_externe', 'confirmee',
])

export function createFakeEcom() {
  const state = {
    account:  { id_fournisseur: 42, nom_fournisseur: 'Ma Boutique', stock: false, colis_0da: true } as Record<string, unknown>,
    tariffs:  [{ wilaya: 16, domicile: 450, stopdesk: 200, annuler: 0 }, { wilaya: 5, domicile: 0, stopdesk: 0, annuler: 100 }],
    desks:    [
      { id: 1, id_wilaya: 16, nom_bureau: 'Centre - Sacré-Cœur', code_stopdesk: '16E', commune: 'Alger Centre' },
      { id: 2, id_wilaya: 16, nom_bureau: 'Bab Ezzouar',         code_stopdesk: '16B', commune: 'Bab Ezzouar' },
      { id: 3, id_wilaya: 31, nom_bureau: 'Oran',                code_stopdesk: '31A', commune: 'Oran' },
    ],
    communes: [
      { id: 1, id_wilaya: 16, commune: 'Hydra',        livrable: true },
      { id: 2, id_wilaya: 16, commune: 'Alger Centre', livrable: true },
      { id: 3, id_wilaya: 16, commune: 'Zone fermée',  livrable: false },
      { id: 4, id_wilaya: 31, commune: 'Oran',         livrable: true },
    ],
    parcels:  [] as FakeEcomParcel[],
    /** Colis reçus par POST colis, acceptés. */
    created:  [] as Record<string, unknown>[],
    requests: [] as FakeEcomRequest[],
    /** Prochaines réponses programmées, par chemin (après /api_v2/). Consommées dans l'ordre. */
    next:     {} as Record<string, Programmed[]>,
  }

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fail = (status: number, code: string, message: string, details?: unknown) =>
    json(status, { error: { code, message, ...(details !== undefined ? { details } : {}) } })

  const hang = (signal: AbortSignal | null | undefined) =>
    new Promise<Response>((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort)
    })

  /** Une ligne de POST colis, avec les contrôles documentés. */
  function createLine(row: Record<string, unknown>, index: number): Record<string, unknown> {
    const refuse = (erreur: string, extra: Record<string, unknown> = {}) =>
      ({ index, ok: false, tracking: null, id_colis: null, tarif_si_livrer: null, erreur, ...extra })
    const wilaya = Number(row.id_wilaya)
    const desk   = row.stopdesk === 1
    let commune: string
    if (desk) {
      const found = state.desks.find((d) => d.id_wilaya === wilaya && d.code_stopdesk === row.code_stopdesk)
      if (!found) return refuse(`stopdesk introuvable (code=${row.code_stopdesk}, wilaya=${wilaya})`)
      commune = found.commune
    } else {
      const found = state.communes.find((c) => c.id_wilaya === wilaya && c.commune === row.commune && c.livrable)
      if (!found) return refuse(`commune introuvable dans la wilaya ${wilaya} (commune=${row.commune})`)
      commune = found.commune
    }
    const tariff = state.tariffs.find((t) => t.wilaya === wilaya)
    const fee    = (desk ? tariff?.stopdesk : tariff?.domicile) ?? 0
    if (state.account.colis_0da === false && Number(row.total) < fee) {
      return refuse(`total minimum ${fee} DA pour cette wilaya`, {
        code: 'total_insuffisant', details: { total_minimum: fee, id_wilaya: wilaya, stopdesk: desk },
      })
    }
    state.created.push(row)
    const first = row.confirmee === 1 ? 'En Traitement' : 'En Préparation'
    const parcel = ecomParcel({
      situation: first, etat_logistique: null, nom_complet: row.nom_complet, mobile: row.mobile_1, commune, id_wilaya: wilaya,
      article: row.article, total: row.total, stopdesk: desk ? 1 : 0, code_stopdesk: desk ? row.code_stopdesk : null,
      id_externe: (row.id_externe as string) || null, historique: [step('En Préparation', '2026-12-20 10:00:00+00:00')],
    })
    state.parcels.push(parcel)
    return { index, ok: true, tracking: parcel.tracking, id_colis: seq, tarif_si_livrer: fee, tarif_si_annuler: 0, erreur: null }
  }

  async function fetch(input: URL | string, init: RequestInit = {}): Promise<Response> {
    const url     = new URL(String(input))
    const method  = init.method ?? 'GET'
    const headers = new Headers(init.headers)
    const body    = typeof init.body === 'string' ? JSON.parse(init.body) as unknown : null
    state.requests.push({ method, url, headers, body })
    if (url.origin !== 'https://ecom-dz.com' || !url.pathname.startsWith('/api_v2/')) throw new TypeError('fetch failed')
    const path = url.pathname.slice('/api_v2/'.length)

    const programmed = state.next[path]?.shift()
    if (programmed === 'hang') return hang(init.signal)
    if (programmed) return json(programmed.status, programmed.body)
    if (headers.get('x-api-key') !== FAKE_ECOM_KEY || headers.get('x-api-token') !== FAKE_ECOM_TOKEN) {
      return fail(401, 'api_non_autorise', 'Clé ou token API invalide, ou accès désactivé')
    }

    const wilaya = Number(url.searchParams.get('id_wilaya'))
    const sent   = (body ?? {}) as Record<string, unknown>
    switch (`${method} ${path}`) {
      case 'GET test':      return json(200, state.account)
      case 'GET tarifs':    return json(200, { id_fournisseur: 42, service: 35, emballage: 65, wilayas: state.tariffs })
      case 'GET stopdesks': return json(200, state.desks.filter((d) => d.id_wilaya === wilaya))
      case 'GET communes':  return json(200, state.communes.filter((c) => c.id_wilaya === wilaya))
      case 'POST colis': {
        if (!Array.isArray(body)) return fail(422, 'validation', 'Données invalides')
        const unknown = body.flatMap((r, i) => Object.keys(r as object).filter((k) => !CREATE_FIELDS.has(k)).map((k) => ({ champ: `${i}.${k}`, raison: 'Extra inputs are not permitted' })))
        if (unknown.length > 0) return fail(422, 'validation', 'Données invalides', unknown)
        const resultats = body.map((r, i) => createLine(r as Record<string, unknown>, i))
        const crees = resultats.filter((r) => r.ok).length
        return json(201, { total: body.length, crees, echecs: body.length - crees, resultats })
      }
      case 'POST colis/statuts':
        return json(200, {
          trackings:   [],
          id_externes: ((sent.id_externes ?? []) as string[]).map((id) => {
            const colis = state.parcels.filter((p) => p.id_externe === id)
            return { id_externe: id, trouve: colis.length > 0, colis }
          }),
        })
      case 'POST colis/historique':
        return json(200, {
          resultats: ((sent.trackings ?? []) as string[]).map((t) => {
            const p = state.parcels.find((x) => x.tracking === t)
            return { tracking: t, id_externe: p?.id_externe ?? null, trouve: !!p, historique: p?.historique ?? [] }
          }),
        })
    }
    if (method === 'GET' && path.startsWith('colis/')) {
      const p = state.parcels.find((x) => x.tracking === decodeURIComponent(path.slice('colis/'.length)))
      return p ? json(200, p) : fail(404, 'colis_introuvable', 'Colis introuvable')
    }
    return fail(404, 'introuvable', 'Not Found')
  }

  /** Programme les prochaines réponses d'un chemin (ex. `colis`). */
  const program = (path: string, ...responses: Programmed[]) => {
    state.next[path] = [...(state.next[path] ?? []), ...responses]
  }

  return { state, fetch, program }
}
