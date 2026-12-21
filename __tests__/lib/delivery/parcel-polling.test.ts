// Suivi des colis Yalidine sans webhook : à l'ouverture d'une réclamation et
// une fois par jour. `fetch` est remplacé par le faux serveur Yalidine ; la
// base est en mémoire.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from './fake-yalidine'
import { createFakeDb, type FakeDb } from './fake-db'

const h = vi.hoisted(() => ({
  db:                 null as unknown as FakeDb,
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockRateLimit:      vi.fn(),
  mockLog:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/prisma', () => ({ get prisma() { return h.db.prisma } }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: h.mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: h.mockMarkUnverified }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.mockRateLimit }))
vi.mock('@/lib/logger', () => ({ log: h.mockLog }))

import {
  applyParcelHistory,
  createRateLimiter,
  pollAllParcels,
  refreshClaimParcels,
  CLAIM_REFRESH_INTERVAL_MS,
  type Clock,
} from '@/lib/delivery/parcel-polling'

const CREDS  = { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN }
const VENDOR = 'vendorY'
const CLAIM  = 'clm_000000000000000000yal'
let yal: ReturnType<typeof createFakeYalidine>

const at = (hhmm: string) => `2026-12-05 ${hhmm}:00`
/** Même instant en UTC (Yalidine : heure d'Alger, UTC+1). */
const utc = (hhmm: string) => new Date(`2026-12-05T${hhmm}:00+01:00`)

let seq = 0
function seedOperation(o: {
  claimId?: string; vendorId?: string; provider?: string; type?: string; logisticStatus?: string | null
  manualStep?: string | null; opUpdatedAt?: Date; parcels?: { tracking: string; role?: 'NEW' | 'RETURN'; rawStateName?: string | null; lastEventAt?: Date | null; updatedAt?: Date }[]
} = {}) {
  const claimId  = o.claimId ?? CLAIM
  const vendorId = o.vendorId ?? VENDOR
  if (!h.db.t.claims.some((c) => c.id === claimId)) h.db.t.claims.push({ id: claimId, vendorId })
  const opId = `op${++seq}`
  const now  = new Date('2026-12-05T08:00:00Z')
  h.db.t.operations.push({
    id: opId, claimId, provider: o.provider ?? 'YALIDINE', type: o.type ?? 'EXCHANGE', requestStatus: 'CREATED',
    logisticStatus: o.logisticStatus === undefined ? 'CREATED' : o.logisticStatus, manualStep: o.manualStep ?? null,
    manualConfirmedAt: null, completedAt: null, createdAt: now, updatedAt: o.opUpdatedAt ?? now,
  })
  for (const p of o.parcels ?? [{ tracking: 'yal-NEW1' }]) {
    h.db.t.parcels.push({
      id: `pc-${p.tracking}`, operationId: opId, role: p.role ?? 'NEW', externalParcelId: p.tracking, trackingNumber: p.tracking,
      rawStateName: p.rawStateName ?? null, isReturn: false, lastEventAt: p.lastEventAt ?? null,
      createdAt: now, updatedAt: p.updatedAt ?? now,
    })
    // Colis connu de Yalidine (relu pour chercher le colis retour d'un échange).
    if (!yal.state.parcels.some((x) => x.tracking === p.tracking)) {
      yal.state.parcels.push(yalParcel({ tracking: p.tracking, order_id: `CMD-${opId}-ECH`, last_status: p.rawStateName ?? 'En préparation' }))
    }
  }
  return opId
}

const history = (tracking: string, entries: [string, string][]) => {
  yal.state.histories[tracking] = entries.map(([status, hhmm]) => ({ status, date_status: at(hhmm), reason: null }))
}
const historyCalls = () => yal.state.requests.filter((r) => r.url.pathname.startsWith('/v1/histories/'))
const parcel = (tracking: string) => h.db.t.parcels.find((p) => p.externalParcelId === tracking)!
const events = (tracking: string) => h.db.t.parcelEvents.filter((e) => e.parcelId === `pc-${tracking}`)

beforeEach(() => {
  vi.clearAllMocks()
  h.db = createFakeDb()
  yal  = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(yal.fetch))
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'YALIDINE' ? { ok: true, credentials: CREDS } : { ok: false, reason: 'not_connected' })
  h.mockMarkUnverified.mockResolvedValue(undefined)
  h.mockRateLimit.mockResolvedValue(true)
})
afterEach(() => vi.unstubAllGlobals())

// ── À l'ouverture d'une réclamation ─────────────────────────────────────────

describe('ouverture d’une réclamation', () => {
  it('applique les nouveaux statuts de /histories, dans l’ordre des dates', async () => {
    seedOperation()
    // Ordre de l'API quelconque : seules les dates comptent.
    history('yal-NEW1', [['Sorti en livraison', '12:00'], ['En préparation', '10:00'], ['Expédié', '11:00']])

    const res = await refreshClaimParcels(CLAIM)
    expect(res).toMatchObject({ polled: 1, newEvents: 3, errors: 0 })
    expect(res.transitions).toEqual([{ operationId: 'op' + seq, type: 'EXCHANGE', from: 'CREATED', to: 'IN_PROGRESS' }])
    expect(historyCalls().map((r) => r.url.pathname)).toEqual(['/v1/histories/yal-NEW1'])

    expect(events('yal-NEW1').map((e) => e.stateName)).toEqual(['En préparation', 'Expédié', 'Sorti en livraison'])
    expect(events('yal-NEW1')[0]).toMatchObject({ eventType: 'status.polled', occurredAt: utc('10:00') })
    expect(parcel('yal-NEW1')).toMatchObject({ rawStateName: 'Sorti en livraison', lastEventAt: utc('12:00') })
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'IN_PROGRESS', completedAt: null })
  })

  it('pas de doublon : un historique déjà appliqué ne change rien', async () => {
    seedOperation()
    history('yal-NEW1', [['En préparation', '10:00'], ['Expédié', '11:00']])
    await refreshClaimParcels(CLAIM)
    const again = await refreshClaimParcels(CLAIM)
    expect(again).toMatchObject({ polled: 1, newEvents: 0, transitions: [] })
    expect(events('yal-NEW1')).toHaveLength(2)

    // Un seul état nouveau : un seul ajout.
    history('yal-NEW1', [['En préparation', '10:00'], ['Expédié', '11:00'], ['Sorti en livraison', '12:00']])
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ newEvents: 1 })
    expect(events('yal-NEW1')).toHaveLength(3)
  })

  it('un état plus ancien que le dernier appliqué est historisé sans remplacer l’état courant', async () => {
    seedOperation({ parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Sorti en livraison', lastEventAt: utc('13:00') }] })
    history('yal-NEW1', [['Centre', '12:30']])
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ newEvents: 1 })
    expect(parcel('yal-NEW1')).toMatchObject({ rawStateName: 'Sorti en livraison', lastEventAt: utc('13:00') })
  })

  it('livré → opération terminée (date enregistrée), puis colis terminé : plus interrogé', async () => {
    seedOperation({ logisticStatus: 'IN_PROGRESS' })
    history('yal-NEW1', [['Sorti en livraison', '12:00'], ['Livré', '15:00']])
    const res = await refreshClaimParcels(CLAIM)
    expect(res.transitions).toEqual([expect.objectContaining({ from: 'IN_PROGRESS', to: 'COMPLETED' })])
    expect(h.db.t.operations[0].completedAt).toBeInstanceOf(Date)

    yal.state.requests.length = 0
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ skipped: 'nothing', polled: 0 })
    expect(yal.state.requests).toHaveLength(0)
  })

  it('« Tentative échouée » : reste en cours ; « Echèc livraison » (début du retour, doc §4e) : échec', async () => {
    seedOperation({ type: 'REPAIR_RESEND', logisticStatus: 'IN_PROGRESS' })
    history('yal-NEW1', [['Tentative échouée', '12:00']])
    expect((await refreshClaimParcels(CLAIM)).transitions).toEqual([])
    expect(parcel('yal-NEW1')).toMatchObject({ rawStateName: 'Tentative échouée', isReturn: false })

    history('yal-NEW1', [['Tentative échouée', '12:00'], ['Echèc livraison', '16:00']])
    const res = await refreshClaimParcels(CLAIM)
    expect(res.transitions).toEqual([expect.objectContaining({ from: 'IN_PROGRESS', to: 'FAILED' })])
    expect(parcel('yal-NEW1')).toMatchObject({ rawStateName: 'Echèc livraison', isReturn: true })
  })

  it('un rafraîchissement par réclamation toutes les 5 minutes', async () => {
    seedOperation()
    h.mockRateLimit.mockResolvedValue(false)
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ skipped: 'rate_limited', polled: 0 })
    expect(h.mockRateLimit).toHaveBeenCalledWith(`delivery-poll:${CLAIM}`, 1, CLAIM_REFRESH_INTERVAL_MS)
    expect(CLAIM_REFRESH_INTERVAL_MS).toBe(5 * 60_000)
    expect(yal.state.requests).toHaveLength(0)
  })

  it('rien à interroger (ZR, étape manuelle, opération terminée, colis terminé) : ni appel, ni limite consommée', async () => {
    seedOperation({ provider: 'ZR_EXPRESS', parcels: [{ tracking: 'zr-1' }] })
    seedOperation({ type: 'REFUND', manualStep: 'REFUND_PAID', parcels: [] })
    seedOperation({ type: 'REPAIR_RESEND', logisticStatus: 'COMPLETED', parcels: [{ tracking: 'yal-DONE' }] })
    seedOperation({ type: 'EXCHANGE', parcels: [{ tracking: 'yal-BACK', rawStateName: 'Retourné au vendeur' }] })
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ skipped: 'nothing' })
    expect(h.mockRateLimit).not.toHaveBeenCalled()
    expect(yal.state.requests).toHaveLength(0)
  })

  it('échange : colis principal et colis retour interrogés', async () => {
    seedOperation({ parcels: [{ tracking: 'yal-NEW1' }, { tracking: 'yal-RET1', role: 'RETURN' }] })
    history('yal-NEW1', [['Livré', '12:00']])
    history('yal-RET1', [['Retour vers vendeur', '13:00']])
    const res = await refreshClaimParcels(CLAIM)
    expect(res.polled).toBe(2)
    expect(h.db.t.operations[0].logisticStatus).toBe('IN_PROGRESS') // retour pas encore revenu
  })
})

describe('une erreur Yalidine ne casse jamais l’affichage', () => {
  it('Yalidine en 500, injoignable ou 429 : résumé en erreur, rien ne lève, rien n’est écrit', async () => {
    // Renvoi : aucune recherche de colis retour, la panne touche l'historique.
    seedOperation({ type: 'REPAIR_RESEND' })
    for (const fail of [
      () => yal.respond({ status: 500 }),
      () => yal.networkError(),
      () => { yal.respond({ status: 429, headers: { 'retry-after': '60' } }) },
    ]) {
      fail()
      const res = await refreshClaimParcels(CLAIM)
      expect(res).toMatchObject({ polled: 0, errors: 1, transitions: [] })
    }
    expect(h.db.t.parcelEvents).toHaveLength(0)
    expect(h.db.t.operations[0].logisticStatus).toBe('CREATED')
  })

  it('Yalidine trop lent : abandon dans le délai imparti', async () => {
    seedOperation()
    yal.hang()
    const started = Date.now()
    const res = await refreshClaimParcels(CLAIM, { budgetMs: 50 })
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(res).toMatchObject({ polled: 0, errors: 1 })
  })

  it('identifiants refusés : intégration marquée à reconnecter', async () => {
    seedOperation()
    yal.respond({ status: 401 })
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ errors: 1 })
    expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, 'YALIDINE')
  })

  it('intégration déconnectée : aucun appel', async () => {
    seedOperation()
    h.mockCreds.mockResolvedValue({ ok: false, reason: 'not_connected' })
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ polled: 0, errors: 0 })
    expect(yal.state.requests).toHaveLength(0)
  })

  it('base en panne : résumé « error », rien ne lève', async () => {
    seedOperation()
    h.db.prisma.deliveryOperation.findMany = async () => { throw new Error('db down') }
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ skipped: 'error', polled: 0 })
  })

  it('aucun token ni donnée client dans les journaux', async () => {
    seedOperation()
    yal.respond({ status: 500, body: { error: { message: `bad ${FAKE_API_TOKEN}` } } })
    await refreshClaimParcels(CLAIM)
    const logged = JSON.stringify([...h.mockLog.info.mock.calls, ...h.mockLog.warn.mock.calls, ...h.mockLog.error.mock.calls])
    expect(logged).not.toContain(FAKE_API_TOKEN)
  })
})

describe('applyParcelHistory', () => {
  it('entrées vides ou sans statut : rien n’est écrit', async () => {
    const opId = seedOperation()
    expect(await applyParcelHistory({ parcelId: 'pc-yal-NEW1', operationId: opId }, [])).toEqual({ newEvents: 0, transition: null })
    expect(await applyParcelHistory({ parcelId: 'pc-yal-NEW1', operationId: opId }, [{ rawStatus: '  ', isReturn: null, occurredAt: new Date() }]))
      .toEqual({ newEvents: 0, transition: null })
    expect(h.db.t.parcelEvents).toHaveLength(0)
  })

  it('doublons dans un même historique : un seul enregistré', async () => {
    const opId = seedOperation()
    const e = { rawStatus: 'Expédié', isReturn: false, occurredAt: utc('11:00') }
    expect(await applyParcelHistory({ parcelId: 'pc-yal-NEW1', operationId: opId }, [e, { ...e }])).toMatchObject({ newEvents: 1 })
  })
})

// ── Passage quotidien ────────────────────────────────────────────────────────

/** Horloge simulée : `sleep` avance le temps sans attendre. */
function fakeClock(start = 1_000_000): Clock & { t: number } {
  const c = {
    t: start,
    now: () => c.t,
    sleep: async (ms: number) => { c.t += ms },
  }
  return c
}

describe('limiteur', () => {
  it('5 par seconde et 50 par minute', async () => {
    const clock = fakeClock()
    const limiter = createRateLimiter([{ count: 5, windowMs: 1_000 }, { count: 50, windowMs: 60_000 }], clock)
    const stamps: number[] = []
    for (let i = 0; i < 60; i++) { await limiter.wait(); stamps.push(clock.now()) }
    const maxIn = (windowMs: number) => Math.max(...stamps.map((s) => stamps.filter((x) => x >= s && x < s + windowMs).length))
    expect(maxIn(1_000)).toBe(5)
    expect(maxIn(60_000)).toBe(50)
    expect(stamps[5] - stamps[0]).toBe(1_000)
    expect(stamps[50] - stamps[0]).toBe(60_000)
  })
})

describe('passage quotidien', () => {
  /** Instant (horloge simulée) de chaque appel à /histories. */
  function trackCalls(clock: Clock) {
    const calls: { at: number; tracking: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.startsWith('/v1/histories/')) calls.push({ at: clock.now(), tracking: decodeURIComponent(url.pathname.slice(14)) })
      return yal.fetch(input, init)
    }))
    return calls
  }

  it('tous les colis non terminés, de tous les marchands, jamais plus de 5 requêtes par seconde', async () => {
    const trackings = Array.from({ length: 12 }, (_, i) => `yal-P${i}`)
    seedOperation({ claimId: 'clm-a', vendorId: 'vA', parcels: trackings.slice(0, 7).map((tracking) => ({ tracking })) })
    seedOperation({ claimId: 'clm-b', vendorId: 'vB', parcels: trackings.slice(7).map((tracking) => ({ tracking })) })
    trackings.forEach((t) => history(t, [['Expédié', '11:00']]))

    const clock = fakeClock()
    const calls = trackCalls(clock)
    const res = await pollAllParcels({ clock })
    expect(res).toMatchObject({ polled: 12, newEvents: 12, errors: 0 })
    expect(calls.map((c) => c.tracking).sort()).toEqual([...trackings].sort())
    const perSecond = Math.max(...calls.map((c) => calls.filter((x) => x.at >= c.at && x.at < c.at + 1_000).length))
    expect(perSecond).toBeLessThanOrEqual(5)
    expect(h.mockRateLimit).not.toHaveBeenCalled() // pas de limite par réclamation pour le passage quotidien
  })

  it('les colis les moins récemment mis à jour d’abord ; arrêt à la fin du budget', async () => {
    seedOperation({
      parcels: [
        { tracking: 'yal-RECENT', updatedAt: new Date('2026-12-05T07:00:00Z') },
        { tracking: 'yal-OLD',    updatedAt: new Date('2026-12-01T07:00:00Z') },
      ],
    })
    const clock = fakeClock()
    const calls = trackCalls(clock)
    await pollAllParcels({ clock })
    expect(calls.map((c) => c.tracking)).toEqual(['yal-OLD', 'yal-RECENT'])

    // 60 colis, 50 par minute au plus, budget de 30 s : le passage s'arrête à 50.
    h.db = createFakeDb()
    seedOperation({ type: 'REPAIR_RESEND', parcels: Array.from({ length: 60 }, (_, i) => ({ tracking: `yal-M${i}` })) })
    const clock2 = fakeClock()
    const calls2 = trackCalls(clock2)
    const res = await pollAllParcels({ clock: clock2, budgetMs: 30_000 })
    expect(calls2).toHaveLength(50)
    expect(res.polled).toBe(50)
  })

  it('plus de 500 opérations sans rien à interroger, plus anciennes : les opérations actives restent suivies', async () => {
    const old = new Date('2026-11-01T08:00:00Z')
    // Terminées : exclues par la requête.
    for (let i = 0; i < 300; i++) {
      seedOperation({ claimId: `clm-done-${i}`, type: 'REPAIR_RESEND', logisticStatus: 'COMPLETED', opUpdatedAt: old,
        parcels: [{ tracking: `yal-D${i}`, rawStateName: 'Livré' }] })
    }
    // Colis terminés, étape manuelle pas encore confirmée : « en cours » sans fin, jamais remises à jour.
    for (let i = 0; i < 600; i++) {
      seedOperation({ claimId: `clm-wait-${i}`, type: 'REFUND', logisticStatus: 'IN_PROGRESS', manualStep: 'REFUND_PAID', opUpdatedAt: old,
        parcels: [{ tracking: `yal-W${i}`, rawStateName: 'Livré' }] })
    }
    seedOperation({ claimId: 'clm-active', type: 'REPAIR_RESEND', parcels: [{ tracking: 'yal-ACTIVE' }] })
    history('yal-ACTIVE', [['Expédié', '11:00']])

    const clock = fakeClock()
    const calls = trackCalls(clock)
    const res = await pollAllParcels({ clock })
    expect(calls.map((c) => c.tracking)).toEqual(['yal-ACTIVE'])
    expect(res).toMatchObject({ polled: 1, newEvents: 1, errors: 0 })
  })

  it('un marchand en erreur n’empêche pas les autres ; quota atteint : ce compte attend le prochain passage', async () => {
    seedOperation({ claimId: 'clm-a', vendorId: 'vA', parcels: [{ tracking: 'yal-A1' }, { tracking: 'yal-A2' }] })
    seedOperation({ claimId: 'clm-b', vendorId: 'vB', parcels: [{ tracking: 'yal-B1' }] })
    history('yal-B1', [['Expédié', '11:00']])
    const clock = fakeClock()
    trackCalls(clock)
    yal.respond({ status: 429, headers: { 'retry-after': '120' } }) // premier appel (vA)
    const res = await pollAllParcels({ clock })
    expect(res).toMatchObject({ errors: 1, polled: 1 })
    expect(events('yal-B1')).toHaveLength(1)
    expect(yal.state.requests.some((r) => r.url.pathname === '/v1/histories/yal-A2')).toBe(false)
  })
})

// ── Colis retour d'échange recherché à chaque rafraîchissement ───────────────

describe('échange sans colis retour : recherché à nouveau à chaque rafraîchissement', () => {
  const annex = (tracking: string, orderId: string) =>
    yalParcel({ tracking, order_id: orderId, is_exchange: true, last_status: 'En préparation' })
  const searchCalls = () => yal.state.requests.filter((r) => r.url.pathname === '/v1/parcels' && r.url.searchParams.get('is_exchange') === '1')
  const returnParcels = () => h.db.t.parcels.filter((p) => p.role === 'RETURN')

  it('colis annexe apparu après la création : rattaché en RETURN et suivi dès ce passage', async () => {
    const opId = seedOperation({ logisticStatus: 'IN_PROGRESS', parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    yal.state.parcels.push(annex('yal-ANX1', `CMD-${opId}-ECH`))
    history('yal-ANX1', [['En préparation', '09:00']])

    const res = await refreshClaimParcels(CLAIM)
    expect(res).toMatchObject({ returnParcelsFound: 1, errors: 0, polled: 2 })
    // Colis principal relu pour son order_id, puis colis annexes de cet order_id.
    expect(yal.state.requests.some((r) => r.url.pathname === '/v1/parcels/yal-NEW1')).toBe(true)
    expect(searchCalls().map((r) => r.url.searchParams.get('order_id'))).toEqual([`CMD-${opId}-ECH`])
    expect(returnParcels()).toEqual([expect.objectContaining({
      operationId: opId, role: 'RETURN', externalParcelId: 'yal-ANX1', trackingNumber: 'yal-ANX1',
    })])
    expect(events('yal-ANX1')).toHaveLength(0) // id généré par la base, pas « pc-yal-ANX1 »
    expect(h.db.t.parcelEvents.filter((e) => e.parcelId === returnParcels()[0].id).map((e) => e.stateName)).toEqual(['En préparation'])
    expect(h.mockLog.info).toHaveBeenCalledWith('delivery.return_parcel_found', expect.objectContaining({ operationId: opId }))
  })

  it('introuvable : rien n’est rattaché ; trouvé au rafraîchissement suivant', async () => {
    const opId = seedOperation({ logisticStatus: 'IN_PROGRESS', parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ returnParcelsFound: 0, errors: 0 })
    expect(returnParcels()).toHaveLength(0)

    yal.state.parcels.push(annex('yal-ANX2', `CMD-${opId}-ECH`))
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ returnParcelsFound: 1 })
    expect(returnParcels().map((p) => p.externalParcelId)).toEqual(['yal-ANX2'])

    // Rattaché : plus aucune recherche.
    const before = searchCalls().length
    await refreshClaimParcels(CLAIM)
    expect(searchCalls()).toHaveLength(before)
  })

  it('même règle qu’à la création : deux colis annexes (ambigu) → rien n’est rattaché', async () => {
    const opId = seedOperation({ parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    yal.state.parcels.push(annex('yal-ANX3', `CMD-${opId}-ECH`), annex('yal-ANX4', `CMD-${opId}-ECH`))
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ returnParcelsFound: 0 })
    expect(returnParcels()).toHaveLength(0)
  })

  it('le colis principal lui-même n’est jamais pris pour le colis retour', async () => {
    const opId = seedOperation({ parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    const main = yal.state.parcels.find((p) => p.tracking === 'yal-NEW1')!
    main.is_exchange = true // même s'il était marqué ainsi
    expect(main.order_id).toBe(`CMD-${opId}-ECH`)
    expect(await refreshClaimParcels(CLAIM)).toMatchObject({ returnParcelsFound: 0 })
    expect(returnParcels()).toHaveLength(0)
  })

  it('aucune recherche : colis retour déjà connu, renvoi, colis principal terminé, échange en échec', async () => {
    seedOperation({ claimId: 'c1', parcels: [{ tracking: 'yal-A', rawStateName: 'Expédié' }, { tracking: 'yal-R', role: 'RETURN' }] })
    seedOperation({ claimId: 'c2', type: 'REPAIR_RESEND', parcels: [{ tracking: 'yal-B', rawStateName: 'Expédié' }] })
    seedOperation({ claimId: 'c3', logisticStatus: 'IN_PROGRESS', parcels: [{ tracking: 'yal-C', rawStateName: 'Livré' }] })
    seedOperation({ claimId: 'c4', logisticStatus: 'FAILED', parcels: [{ tracking: 'yal-D', rawStateName: 'Expédié' }] })
    for (const c of ['c1', 'c2', 'c3', 'c4']) await refreshClaimParcels(c)
    expect(searchCalls()).toHaveLength(0)
  })

  it('Yalidine en erreur pendant la recherche : erreur comptée, l’historique est quand même relu', async () => {
    seedOperation({ parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    history('yal-NEW1', [['Expédié', '10:00'], ['Centre', '11:00']])
    yal.respond({ status: 500 }) // GET /parcels/yal-NEW1
    const res = await refreshClaimParcels(CLAIM)
    expect(res).toMatchObject({ errors: 1, polled: 1, newEvents: 2, returnParcelsFound: 0 })
  })

  it('identifiants refusés pendant la recherche : intégration « à reconnecter », ce compte s’arrête', async () => {
    seedOperation({ parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    yal.respond({ status: 401 })
    const res = await refreshClaimParcels(CLAIM)
    expect(res).toMatchObject({ errors: 1, polled: 0 })
    expect(h.mockMarkUnverified).toHaveBeenCalledWith(VENDOR, 'YALIDINE')
    expect(historyCalls()).toHaveLength(0)
  })

  it('colis annexe déjà rattaché à une autre opération : ignoré sans erreur', async () => {
    const opId = seedOperation({ parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    seedOperation({ claimId: 'other', type: 'REPAIR_RESEND', parcels: [{ tracking: 'yal-ANX9', rawStateName: 'Livré' }] })
    yal.state.parcels.find((p) => p.tracking === 'yal-ANX9')!.order_id = `CMD-${opId}-ECH`
    yal.state.parcels.find((p) => p.tracking === 'yal-ANX9')!.is_exchange = true
    const res = await refreshClaimParcels(CLAIM)
    expect(res).toMatchObject({ returnParcelsFound: 0, errors: 0 })
    expect(returnParcels()).toHaveLength(0)
  })

  it('passage quotidien : recherche faite aussi, ses deux requêtes comptées dans le rythme', async () => {
    const opId = seedOperation({ parcels: [{ tracking: 'yal-NEW1', rawStateName: 'Expédié' }] })
    yal.state.parcels.push(annex('yal-ANX5', `CMD-${opId}-ECH`))
    const res = await pollAllParcels({ clock: fakeClock() })
    expect(res).toMatchObject({ returnParcelsFound: 1, polled: 2 })
    expect(returnParcels().map((p) => p.externalParcelId)).toEqual(['yal-ANX5'])

    // 50 requêtes par minute, budget de 30 s : la recherche en prend 2, il reste 48 historiques.
    h.db = createFakeDb()
    seedOperation({ parcels: Array.from({ length: 60 }, (_, i) => ({ tracking: `yal-Q${i}`, rawStateName: 'Expédié' })) })
    const clock = fakeClock()
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname.startsWith('/v1/histories/')) calls.push(String(input))
      return yal.fetch(input, init)
    }))
    const res2  = await pollAllParcels({ clock, budgetMs: 30_000 })
    expect(calls).toHaveLength(48)
    expect(res2.polled).toBe(48)
  })
})
