import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { z } from 'zod'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from './fake-yalidine'
import {
  cleanDetail,
  createParcel,
  deleteParcel,
  getParcel,
  resolveYalidineUrl,
  retryAfterMs,
  verifyYalidineCredentials,
  yalidineList,
  yalidineRequest,
  YalidineError,
  YalidineNotDeletableError,
  type YalidineParcelInput,
} from '@/lib/delivery/yalidine/client'
import { findYalidineShipmentByTracking } from '@/lib/delivery/yalidine/shipments'

const AUTH = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
let yal: ReturnType<typeof createFakeYalidine>
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  yal = createFakeYalidine()
  fetchMock = vi.fn(yal.fetch)
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const input = (overrides: Partial<YalidineParcelInput> = {}): YalidineParcelInput => ({
  order_id: 'CMD-1-ECH', from_wilaya_name: 'Alger', firstname: 'Ahmed', familyname: 'Benali',
  contact_phone: '0555123456', address: '12 rue des Oliviers', to_wilaya_name: 'Oran', to_commune_name: 'Oran',
  product_list: 'Nike Air Max 42', price: 0, do_insurance: false, declared_value: 8900,
  length: 30, width: 20, height: 12, weight: 2, freeshipping: true, is_stopdesk: false, has_exchange: true,
  product_to_collect: 'Nike Air Max 42', ...overrides,
})

describe('yalidineRequest — authentification et transport', () => {
  it('envoie X-API-ID et X-API-TOKEN, jamais le token dans l’URL', async () => {
    await verifyYalidineCredentials(AUTH)
    const req = yal.state.requests[0]
    expect(req.url.origin + req.url.pathname).toBe('https://api.yalidine.app/v1/wilayas')
    expect(req.headers.get('x-api-id')).toBe(FAKE_API_ID)
    expect(req.headers.get('x-api-token')).toBe(FAKE_API_TOKEN)
    expect(req.url.toString()).not.toContain(FAKE_API_TOKEN)
  })

  it('POST : corps JSON avec Content-Type', async () => {
    await createParcel(AUTH, input())
    const req = yal.state.requests[0]
    expect(req.method).toBe('POST')
    expect(req.headers.get('content-type')).toBe('application/json')
    expect(Array.isArray(req.body)).toBe(true)
  })

  it('erreur réseau → unreachable', async () => {
    yal.networkError()
    await expect(yalidineRequest('wilayas', AUTH, z.unknown())).rejects.toMatchObject({ code: 'unreachable' })
  })

  it('5xx → unreachable ; 404 → unexpected', async () => {
    yal.respond({ status: 503 })
    await expect(yalidineRequest('wilayas', AUTH, z.unknown())).rejects.toMatchObject({ code: 'unreachable', status: 503 })
    yal.respond({ status: 404 })
    await expect(yalidineRequest('wilayas', AUTH, z.unknown())).rejects.toMatchObject({ code: 'unexpected', status: 404 })
  })

  it('refuse un chemin qui sortirait de l’API Yalidine', () => {
    expect(resolveYalidineUrl('https://evil.example/v1/parcels')).toBeNull()
    expect(resolveYalidineUrl('https://api.yalidine.app/v2/parcels')).toBeNull()
    expect(resolveYalidineUrl('parcels?page=2')?.toString()).toBe('https://api.yalidine.app/v1/parcels?page=2')
    expect(resolveYalidineUrl('https://api.yalidine.app/v1/parcels?page=2')).not.toBeNull()
  })
})

describe('verifyYalidineCredentials — GET /wilayas', () => {
  it('200 → ok', async () => {
    expect(await verifyYalidineCredentials(AUTH)).toEqual({ ok: true, accountName: null })
  })

  it('401 ou 403 → invalid_key', async () => {
    expect(await verifyYalidineCredentials({ ...AUTH, apiToken: 'faux' })).toEqual({ ok: false, reason: 'invalid_key' })
    yal.respond({ status: 403 })
    expect(await verifyYalidineCredentials(AUTH)).toEqual({ ok: false, reason: 'invalid_key' })
  })

  it('injoignable → unreachable ; quota épuisé → rate_limited', async () => {
    yal.networkError()
    expect(await verifyYalidineCredentials(AUTH)).toEqual({ ok: false, reason: 'unreachable' })
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    expect(await verifyYalidineCredentials(AUTH)).toEqual({ ok: false, reason: 'rate_limited' })
  })
})

describe('429 et Retry-After', () => {
  it('une seule nouvelle tentative après Retry-After, puis succès', async () => {
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    expect(await verifyYalidineCredentials(AUTH)).toEqual({ ok: true, accountName: null })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('deux 429 de suite → rate_limited, jamais de troisième appel', async () => {
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    yal.respond({ status: 429, headers: { 'retry-after': '0' } })
    await expect(yalidineRequest('wilayas', AUTH, z.unknown())).rejects.toMatchObject({ code: 'rate_limited', status: 429 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('attend la durée demandée avant de réessayer', async () => {
    vi.useFakeTimers()
    yal.respond({ status: 429, headers: { 'retry-after': '2' } })
    let done = false
    const p = yalidineRequest('wilayas', AUTH, z.unknown()).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(1_900)
    expect(done).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    await p
    expect(done).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('Retry-After trop long : pas de nouvelle tentative', async () => {
    yal.respond({ status: 429, headers: { 'retry-after': '3600' } })
    await expect(yalidineRequest('wilayas', AUTH, z.unknown())).rejects.toMatchObject({ code: 'rate_limited' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retryAfterMs : secondes, date HTTP, absent, illisible', () => {
    const now = Date.parse('2026-12-11T10:00:00Z')
    expect(retryAfterMs('3', now)).toBe(3000)
    expect(retryAfterMs('Fri, 11 Dec 2026 10:00:05 GMT', now)).toBe(5000)
    expect(retryAfterMs(null, now)).toBe(1000)
    expect(retryAfterMs('bientôt', now)).toBeNull()
  })
})

describe('pagination — links.next ou links.after', () => {
  const Item = z.object({ id: z.number() })

  it('suit links.next puis links.after jusqu’à has_more = false', async () => {
    yal.respond({ status: 200, body: { has_more: true, data: [{ id: 1 }], links: { next: 'https://api.yalidine.app/v1/wilayas?page=2' } } })
    yal.respond({ status: 200, body: { has_more: true, data: [{ id: 2 }], links: { after: 'wilayas?page=3' } } })
    yal.respond({ status: 200, body: { has_more: false, data: [{ id: 3 }], links: {} } })
    const res = await yalidineList('wilayas', AUTH, Item)
    expect(res).toEqual({ items: [{ id: 1 }, { id: 2 }, { id: 3 }], hasMore: false })
    expect(yal.state.requests.map((r) => r.url.searchParams.get('page'))).toEqual([null, '2', '3'])
    // Le lien suivant porte ses propres paramètres : les identifiants restent en en-têtes.
    expect(yal.state.requests.every((r) => r.headers.get('x-api-token') === FAKE_API_TOKEN)).toBe(true)
  })

  it('ne suit jamais un lien hors de l’API Yalidine', async () => {
    yal.respond({ status: 200, body: { has_more: true, data: [{ id: 1 }], links: { next: 'https://evil.example/v1/wilayas?page=2' } } })
    await expect(yalidineList('wilayas', AUTH, Item)).rejects.toBeInstanceOf(YalidineError)
    expect(yal.state.requests).toHaveLength(1)
  })

  it('maxPages : s’arrête et signale qu’il en reste', async () => {
    yal.respond({ status: 200, body: { has_more: true, data: [{ id: 1 }], links: { next: 'wilayas?page=2' } } })
    expect(await yalidineList('wilayas', AUTH, Item, { maxPages: 1 })).toEqual({ items: [{ id: 1 }], hasMore: true })
  })
})

describe('colis — champs masqués jamais lus', () => {
  it('getParcel ne renvoie ni nom, ni prénom, ni téléphone, ni adresse', async () => {
    const p = yalParcel({ tracking: 'yal-ABC123' })
    yal.state.parcels.push(p)
    const parcel = await getParcel(AUTH, 'yal-ABC123')
    expect(parcel).toMatchObject({ tracking: 'yal-ABC123', last_status: 'Livré', to_wilaya_name: 'Oran', is_stopdesk: false })
    for (const masked of ['firstname', 'familyname', 'contact_phone', 'address']) expect(parcel).not.toHaveProperty(masked)
    expect(JSON.stringify(parcel)).not.toContain('****')
  })
})

describe('getParcel / findYalidineShipmentByTracking — colis inconnu', () => {
  it('200 { total_data: 0, data: [] } (réponse réelle) → YalidineError 404', async () => {
    yal.respond({ status: 200, body: { total_data: 0, data: [] } })
    await expect(getParcel(AUTH, 'yal-NOPE')).rejects.toMatchObject({ code: 'unexpected', status: 404 })
  })

  it.each([
    ['200 et liste vide', { status: 200, body: { total_data: 0, data: [] } }],
    ['404',               { status: 404, body: { error: { message: 'Not found' } } }],
  ])('portail : %s → not_found, pas une erreur', async (_label, response) => {
    yal.respond(response)
    expect(await findYalidineShipmentByTracking(AUTH, 'yal-NOPE')).toEqual({ status: 'not_found' })
  })

  it('autre corps illisible : reste une erreur', async () => {
    yal.respond({ status: 200, body: { data: [{ foo: 1 }] } })
    expect(await findYalidineShipmentByTracking(AUTH, 'yal-NOPE')).toMatchObject({ status: 'error', code: 'unexpected' })
  })
})

describe('createParcel — réponse indexée par order_id', () => {
  it('succès : n° de suivi du colis créé', async () => {
    expect(await createParcel(AUTH, input())).toEqual({ tracking: 'yal-NEW1' })
    expect(yal.state.created).toEqual([input()])
  })

  it('succès partiel : l’entrée de CE colis fait foi, son motif est gardé sans le token', async () => {
    yal.state.createResult['CMD-1-ECH'] = { success: false, message: `commune introuvable (${FAKE_API_TOKEN})` }
    const err = await createParcel(AUTH, input()).catch((e) => e)
    expect(err).toBeInstanceOf(YalidineError)
    expect(err).toMatchObject({ code: 'unexpected', detail: 'commune introuvable (••••)' })
  })

  it('entrée absente de la réponse → unexpected', async () => {
    yal.respond({ status: 200, body: { 'AUTRE': { success: true, tracking: 'yal-X' } } })
    await expect(createParcel(AUTH, input())).rejects.toMatchObject({ code: 'unexpected' })
  })

  it('refus 422 : motif lu, sans le token', async () => {
    yal.respond({ status: 422, body: { error: { message: `price invalide ${FAKE_API_TOKEN}` } } })
    await expect(createParcel(AUTH, input())).rejects.toMatchObject({ code: 'unexpected', status: 422, detail: 'price invalide ••••' })
  })

  it('cleanDetail : tronque et retire le token', () => {
    expect(cleanDetail({ message: 'x'.repeat(500) }, 't')).toHaveLength(400)
    expect(cleanDetail({ errors: ['a', 'b'] }, 'tok')).toBe('a · b')
    expect(cleanDetail(null, 'tok')).toBeUndefined()
  })
})

describe('deleteParcel — DELETE /parcels/:tracking, seulement « En préparation »', () => {
  it('colis « En préparation » : relit le statut puis supprime', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL1', last_status: 'En préparation' }))
    await deleteParcel(AUTH, 'yal-DEL1')
    expect(yal.state.requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([
      'GET /v1/parcels/yal-DEL1',
      'DELETE /v1/parcels/yal-DEL1',
    ])
    expect(yal.state.deleted).toEqual(['yal-DEL1'])
    const del = yal.state.requests[1]
    expect(del.headers.get('x-api-token')).toBe(FAKE_API_TOKEN)
    expect(del.url.toString()).not.toContain(FAKE_API_TOKEN)
  })

  it('statut comparé sans tenir compte de la casse ni de la normalisation des accents', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL2', last_status: ' en pre\u0301paration ' }))
    await deleteParcel(AUTH, 'yal-DEL2')
    expect(yal.state.deleted).toEqual(['yal-DEL2'])
  })

  it('autre statut : aucun DELETE, erreur dédiée avec le statut lu', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL3', last_status: 'Expédié' }))
    const err = await deleteParcel(AUTH, 'yal-DEL3').catch((e) => e)
    expect(err).toBeInstanceOf(YalidineNotDeletableError)
    expect(err).toBeInstanceOf(YalidineError)
    expect(err.lastStatus).toBe('Expédié')
    expect(err.detail).toContain('En préparation')
    expect(yal.state.requests.some((r) => r.method === 'DELETE')).toBe(false)
  })

  it('colis introuvable : 404 → unexpected, aucun DELETE', async () => {
    await expect(deleteParcel(AUTH, 'yal-NOPE')).rejects.toMatchObject({ code: 'unexpected', status: 404 })
    expect(yal.state.requests.some((r) => r.method === 'DELETE')).toBe(false)
  })

  it.each([
    ['objet seul',            (t: string) => ({ tracking: t, deleted: true })],
    ['tableau',               (t: string) => [{ tracking: 'yal-AUTRE', deleted: false }, { tracking: t, deleted: true }]],
    ['objet indexé par tracking', (t: string) => ({ [t]: { tracking: t, deleted: true } })],
    ['deleted en 1',          (t: string) => ({ tracking: t, deleted: 1 })],
  ])('réponse { tracking, deleted: true } (%s) : supprimé', async (_label, body) => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL4', last_status: 'En préparation' }))
    yal.state.deleteResult['yal-DEL4'] = body('yal-DEL4')
    await expect(deleteParcel(AUTH, 'yal-DEL4')).resolves.toBeUndefined()
  })

  it('deleted: false pour CE colis : refus avec les motifs possibles donnés par la doc', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL5', last_status: 'En préparation' }))
    yal.state.deleteResult['yal-DEL5'] = { tracking: 'yal-DEL5', deleted: false }
    const err = await deleteParcel(AUTH, 'yal-DEL5').catch((e) => e)
    expect(err).toMatchObject({ code: 'unexpected', status: 200 })
    expect(err.detail).toContain('n’a pas supprimé')
  })

  it('réponse sans entrée pour CE colis (vide, autre tracking) : refus, rien n’est tenu pour supprimé', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL8', last_status: 'En préparation' }))
    yal.state.deleteResult['yal-DEL8'] = { tracking: 'yal-AUTRE', deleted: true }
    await expect(deleteParcel(AUTH, 'yal-DEL8')).rejects.toMatchObject({ code: 'unexpected', status: 200 })

    fetchMock.mockImplementationOnce(yal.fetch).mockImplementationOnce(async () => new Response(null, { status: 204 }))
    await expect(deleteParcel(AUTH, 'yal-DEL8')).rejects.toMatchObject({ code: 'unexpected' })
  })

  it('refus 4xx au DELETE : motif lu, sans le token', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL6', last_status: 'En préparation' }))
    fetchMock.mockImplementationOnce(yal.fetch).mockImplementationOnce(async () => new Response(
      JSON.stringify({ error: { message: `Colis déjà ramassé ${FAKE_API_TOKEN}` } }), { status: 422 }))
    const err = await deleteParcel(AUTH, 'yal-DEL6').catch((e) => e)
    expect(err).toMatchObject({ code: 'unexpected', status: 422 })
    expect(err.detail).toContain('Colis déjà ramassé')
    expect(String(err.detail)).not.toContain(FAKE_API_TOKEN)
  })

  it('identifiants refusés au DELETE → unauthorized', async () => {
    yal.state.parcels.push(yalParcel({ tracking: 'yal-DEL7', last_status: 'En préparation' }))
    fetchMock.mockImplementationOnce(yal.fetch).mockImplementationOnce(async () => new Response('{}', { status: 401 }))
    await expect(deleteParcel(AUTH, 'yal-DEL7')).rejects.toMatchObject({ code: 'unauthorized', status: 401 })
    expect(fetchMock.mock.calls).toHaveLength(2)
  })
})
