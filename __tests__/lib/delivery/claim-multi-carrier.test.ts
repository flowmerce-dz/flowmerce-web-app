// Vérification d'une réclamation chez plusieurs transporteurs
// (lib/delivery/claim-verification.ts, lib/delivery/carrier-search.ts).
//
//   · `decideClaimShipment` : choix du résultat, fonction pure, sans réseau ;
//   · `verifyClaimShipment` : ordre et budget des appels, société indiquée,
//     clé refusée, téléphone exigé. Les adaptateurs sont simulés : chaque
//     transporteur répond ce que le test lui fait répondre.

import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest'
import type { OriginalShipment, OriginalShipmentLookup, TrackedShipmentLookup } from '@/lib/delivery/types'

const h = vi.hoisted(() => {
  const keys = ['ZR_EXPRESS', 'YALIDINE', 'GUEPEX', 'ZIMOU', 'ECOTRACK', 'NOEST', 'MDM', 'ECOM_DELIVERY', 'MAYSTRO'] as const
  const mocks = () => Object.fromEntries(keys.map((k) => [k, vi.fn()])) as Record<(typeof keys)[number], Mock>
  return {
    keys,
    /** `findOriginalShipment` de chaque transporteur. */
    find:  mocks(),
    /** `findShipmentByTracking` de chaque transporteur. */
    track: mocks(),
    creds: vi.fn(),
    mark:  vi.fn(),
    log:   { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
})

vi.mock('@/lib/delivery/adapters', () => ({
  DELIVERY_ADAPTERS: Object.fromEntries(h.keys.map((k) => [k, {
    capabilities:          { verifyShipment: true },
    requiresCustomerPhone: k === 'YALIDINE' || k === 'GUEPEX',
    findOriginalShipment:  (...args: unknown[]) => h.find[k](...args),
    findShipmentByTracking: (...args: unknown[]) => h.track[k](...args),
  }])),
}))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: h.creds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: h.mark }))
vi.mock('@/lib/logger', () => ({ log: h.log }))

import {
  decideClaimShipment,
  verifyClaimShipment,
  type CarrierLookup,
} from '@/lib/delivery/claim-verification'
import { CARRIER_SEARCH_TIMEOUT_MS, HINTED_CARRIER_TIMEOUT_MS } from '@/lib/delivery/carrier-search'

type Provider = (typeof h.keys)[number]

// ── Données ──────────────────────────────────────────────────────────────────

const parcel = (o: Partial<OriginalShipment> = {}): OriginalShipment => ({
  externalParcelId: 'PCL-1',
  trackingNumber:   'TRK-1',
  returned:         false,
  delivered:        true,
  deliveredAt:      new Date('2026-12-03T10:00:00Z'),
  products:         [{ productSku: null, productName: 'Nike Air Max' }],
  productSkus:      false,
  customerPhones:   null,
  ...o,
})
const delivered  = (o: Partial<OriginalShipment> = {}): OriginalShipmentLookup => ({ status: 'found', shipment: parcel(o) })
const inTransit  = (o: Partial<OriginalShipment> = {}): OriginalShipmentLookup => delivered({ delivered: false, deliveredAt: null, ...o })
const returned   = (o: Partial<OriginalShipment> = {}): OriginalShipmentLookup => delivered({ returned: true, ...o })
const notFound:  OriginalShipmentLookup = { status: 'not_found' }
const multiple:  OriginalShipmentLookup = { status: 'multiple', count: 2 }
const failed  = (code: 'unreachable' | 'unauthorized' | 'timeout' = 'unreachable'): OriginalShipmentLookup =>
  ({ status: 'error', code, parcel: null })
const trackingMissing: OriginalShipmentLookup = { status: 'unverified', reason: 'tracking_missing', parcel: null, customerPhones: null }
const incomplete: OriginalShipmentLookup = { status: 'incomplete', code: 'search_truncated', parcel: null }
const refMismatch: OriginalShipmentLookup = {
  status: 'unverified', reason: 'reference_mismatch',
  parcel: { externalParcelId: 'NST-9', trackingNumber: 'NST-9' }, customerPhones: ['0661000000'],
}

const l = (provider: Provider, lookup: OriginalShipmentLookup): CarrierLookup => ({ provider, lookup })

/** Marchand connecté à ces transporteurs ; chacun répond `answers[p]` (défaut : introuvable). */
function connect(answers: Partial<Record<Provider, OriginalShipmentLookup | (() => Promise<OriginalShipmentLookup>)>>) {
  h.creds.mockImplementation(async (_v: string, p: Provider) =>
    p in answers ? { ok: true, credentials: { p } } : { ok: false, reason: 'not_connected' })
  for (const [p, a] of Object.entries(answers)) {
    h.find[p as Provider].mockImplementation(typeof a === 'function' ? a : async () => a)
  }
}

const input = (o: Partial<Parameters<typeof verifyClaimShipment>[0]> = {}) => ({
  vendorId:      'vendor-1',
  orderId:       'CMD-1',
  customerPhone: '0555 12 34 56',
  productSku:    null,
  productName:   'Nike Air Max',
  ...o,
})

const called = () => h.keys.filter((k) => h.find[k].mock.calls.length > 0)

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of h.keys) { h.find[k].mockReset(); h.track[k].mockReset() }
  h.mark.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// ── Choix du résultat (pur) ──────────────────────────────────────────────────

describe('decideClaimShipment', () => {
  it('1. n° de suivi fourni : le colis livré qui le porte est retenu, même avec un autre livré', () => {
    const d = decideClaimShipment(
      [l('YALIDINE', delivered({ trackingNumber: 'yal-A' })), l('MDM', delivered({ trackingNumber: 'DLV-B' }))],
      { trackingNumber: ' DLV-B ' },
    )
    expect(d).toMatchObject({ kind: 'retained', rule: 'tracking_match', provider: 'MDM' })
  })

  it('1. n° de suivi fourni : correspondance exacte seulement', () => {
    const d = decideClaimShipment(
      [l('YALIDINE', delivered({ trackingNumber: 'yal-A' })), l('MDM', delivered({ trackingNumber: 'DLV-B' }))],
      { trackingNumber: 'dlv-b' },
    )
    expect(d).toMatchObject({ kind: 'ambiguous', reason: 'multiple_delivered' })
  })

  it('2. un seul colis livré : retenu', () => {
    expect(decideClaimShipment([l('YALIDINE', notFound), l('MDM', delivered())]))
      .toMatchObject({ kind: 'retained', rule: 'single_delivered', provider: 'MDM' })
  })

  it('2. retourné chez l’un, livré chez l’autre : le livré est retenu', () => {
    expect(decideClaimShipment([l('YALIDINE', returned()), l('MDM', delivered())]))
      .toMatchObject({ kind: 'retained', provider: 'MDM' })
  })

  it('2. livré chez l’un, l’autre en erreur : le livré est retenu', () => {
    expect(decideClaimShipment([l('YALIDINE', failed()), l('MDM', delivered())]))
      .toMatchObject({ kind: 'retained', provider: 'MDM' })
  })

  it('2. exception : un autre répond `multiple` → règle 3', () => {
    expect(decideClaimShipment([l('ZR_EXPRESS', multiple), l('MDM', delivered())]))
      .toMatchObject({ kind: 'ambiguous', reason: 'multiple_delivered' })
  })

  it('3. deux colis livrés : ambigu, transporteur de la société indiquée, sinon le premier livré', () => {
    const lookups = [l('YALIDINE', delivered()), l('MDM', delivered())]
    expect(decideClaimShipment(lookups)).toEqual({ kind: 'ambiguous', reason: 'multiple_delivered', provider: 'YALIDINE' })
    expect(decideClaimShipment(lookups, { hint: 'MDM' })).toMatchObject({ provider: 'MDM' })
  })

  it('4. colis en cours de livraison : refus PARCEL_NOT_DELIVERED, même avec un retourné', () => {
    expect(decideClaimShipment([l('YALIDINE', returned()), l('MDM', inTransit())]))
      .toEqual({ kind: 'blocked', code: 'PARCEL_NOT_DELIVERED', provider: 'MDM' })
  })

  it('5. retourné, tous les autres certains : refus PARCEL_RETURNED', () => {
    expect(decideClaimShipment([l('YALIDINE', returned()), l('MDM', notFound), l('ZR_EXPRESS', multiple)]))
      .toEqual({ kind: 'blocked', code: 'PARCEL_RETURNED', provider: 'YALIDINE' })
  })

  it.each([
    ['en erreur', failed()],
    ['`unverified`', trackingMissing],
    ['`incomplete`', incomplete],
  ])('5. retourné, un autre %s : UNVERIFIED (le produit a pu partir ailleurs)', (_l, other) => {
    expect(decideClaimShipment([l('YALIDINE', returned()), l('MDM', other)]))
      .toEqual({ kind: 'ambiguous', reason: 'returned_uncertain', provider: 'YALIDINE' })
  })

  it('6. `unverified` avec un colis lu : enregistré tel quel, sur son transporteur', () => {
    const d = decideClaimShipment([l('MDM', failed()), l('NOEST', refMismatch)], { hint: 'MDM' })
    expect(d).toEqual({ kind: 'unverified', provider: 'NOEST', lookup: refMismatch })
  })

  it('7. erreur : UNVERIFIED ; sans colis lu, transporteur de la société indiquée', () => {
    expect(decideClaimShipment([l('YALIDINE', notFound), l('MDM', failed('timeout'))]))
      .toMatchObject({ kind: 'error', provider: 'MDM', reason: 'timeout' })
    expect(decideClaimShipment([l('YALIDINE', notFound), l('MDM', failed())], { hint: 'YALIDINE' }))
      .toMatchObject({ kind: 'error', provider: 'YALIDINE' })
  })

  it('7. erreur avec un colis déjà identifié : transporteur de ce colis', () => {
    const err: OriginalShipmentLookup = { status: 'error', code: 'unreachable', parcel: { externalParcelId: 'X', trackingNumber: 'X' } }
    expect(decideClaimShipment([l('YALIDINE', notFound), l('ZR_EXPRESS', err)], { hint: 'YALIDINE' }))
      .toMatchObject({ kind: 'error', provider: 'ZR_EXPRESS' })
  })

  it('7. `tracking_missing` : UNVERIFIED', () => {
    expect(decideClaimShipment([l('ZR_EXPRESS', notFound), l('MDM', trackingMissing)]))
      .toMatchObject({ kind: 'unverified', provider: 'MDM' })
  })

  it('7. motif du journal : `reason` de l’appelant à la place du code', () => {
    const lookups = [{ provider: 'MDM' as const, lookup: failed(), reason: 'credentials_unreadable' }]
    expect(decideClaimShipment(lookups)).toMatchObject({ kind: 'error', reason: 'credentials_unreadable' })
  })

  it('8. recherche tronquée, sans colis ailleurs : ambigu (UNVERIFIED), jamais introuvable', () => {
    const truncated = { kind: 'ambiguous', reason: 'search_truncated', provider: 'ECOTRACK' }
    expect(decideClaimShipment([l('ECOTRACK', incomplete)])).toEqual(truncated)
    expect(decideClaimShipment([l('YALIDINE', notFound), l('ECOTRACK', incomplete), l('ZR_EXPRESS', multiple)])).toEqual(truncated)
    expect(decideClaimShipment([l('ECOTRACK', incomplete), l('YALIDINE', notFound)], { hint: 'YALIDINE' }))
      .toEqual({ ...truncated, provider: 'YALIDINE' })
  })

  it('8. recherche tronquée chez l’un : un colis livré ou en cours, ou une erreur, chez l’autre prime', () => {
    expect(decideClaimShipment([l('ECOTRACK', incomplete), l('MDM', delivered())]))
      .toMatchObject({ kind: 'retained', rule: 'single_delivered', provider: 'MDM' })
    expect(decideClaimShipment([l('ECOTRACK', incomplete), l('MDM', inTransit())]))
      .toMatchObject({ kind: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
    expect(decideClaimShipment([l('ECOTRACK', incomplete), l('MDM', failed())])).toMatchObject({ kind: 'error', provider: 'MDM' })
  })

  it('9. introuvable partout : PARCEL_NOT_FOUND ; `multiple` seul reste introuvable', () => {
    expect(decideClaimShipment([l('YALIDINE', notFound), l('MDM', notFound)]))
      .toEqual({ kind: 'not_found', provider: 'YALIDINE', reason: 'not_found' })
    expect(decideClaimShipment([l('YALIDINE', notFound), l('ZR_EXPRESS', multiple)], { hint: 'YALIDINE' }))
      .toEqual({ kind: 'not_found', provider: 'YALIDINE', reason: 'multiple' })
  })

  it('un seul transporteur : chaque réponse donne le même résultat qu’avant', () => {
    expect(decideClaimShipment([l('ZR_EXPRESS', delivered())])).toMatchObject({ kind: 'retained', provider: 'ZR_EXPRESS' })
    expect(decideClaimShipment([l('ZR_EXPRESS', inTransit())])).toMatchObject({ kind: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
    expect(decideClaimShipment([l('ZR_EXPRESS', returned())])).toMatchObject({ kind: 'blocked', code: 'PARCEL_RETURNED' })
    expect(decideClaimShipment([l('ZR_EXPRESS', returned({ delivered: false }))])).toMatchObject({ kind: 'blocked', code: 'PARCEL_RETURNED' })
    expect(decideClaimShipment([l('ZR_EXPRESS', notFound)])).toMatchObject({ kind: 'not_found', reason: 'not_found' })
    expect(decideClaimShipment([l('ZR_EXPRESS', multiple)])).toMatchObject({ kind: 'not_found', reason: 'multiple' })
    expect(decideClaimShipment([l('ZR_EXPRESS', failed())])).toMatchObject({ kind: 'error', provider: 'ZR_EXPRESS' })
    expect(decideClaimShipment([l('NOEST', refMismatch)])).toMatchObject({ kind: 'unverified', provider: 'NOEST' })
    expect(decideClaimShipment([l('MDM', trackingMissing)])).toMatchObject({ kind: 'unverified', provider: 'MDM' })
  })
})

// ── Vérification ─────────────────────────────────────────────────────────────

describe('verifyClaimShipment, plusieurs transporteurs', () => {
  it('sans société indiquée : tous interrogés', async () => {
    connect({ YALIDINE: notFound, ECOTRACK: notFound, MDM: delivered() })
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
    expect(called()).toEqual(['YALIDINE', 'ECOTRACK', 'MDM'])
  })

  it('société indiquée correcte : les autres ne sont pas appelés', async () => {
    connect({ YALIDINE: notFound, ECOTRACK: notFound, MDM: delivered() })
    const res = await verifyClaimShipment(input({ carrierHint: 'MDM' }))
    expect(res).toMatchObject({ shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
    expect(called()).toEqual(['MDM'])
  })

  it.each([
    ['fausse',       'YALIDINE'],
    ['inconnue',     'DHL'],
    ['mal formée',   '<script>'],
    ['déconnectée',  'NOEST'],
  ])('société indiquée %s : colis trouvé ailleurs, sans erreur', async (_l, hint) => {
    connect({ YALIDINE: notFound, MDM: delivered() })
    const res = await verifyClaimShipment(input({ carrierHint: hint }))
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
  })

  it('société indiquée en cours de livraison : les autres interrogés quand même', async () => {
    connect({ YALIDINE: inTransit(), MDM: delivered() })
    const res = await verifyClaimShipment(input({ carrierHint: 'YALIDINE' }))
    expect(res).toMatchObject({ shipment: { provider: 'MDM' } })
    expect(called()).toEqual(['YALIDINE', 'MDM'])
  })

  it('session du portail : son transporteur prime sur la société indiquée', async () => {
    connect({ YALIDINE: delivered({ trackingNumber: 'yal-A' }), MDM: delivered({ trackingNumber: 'DLV-B' }) })
    await verifyClaimShipment(input({ provider: 'YALIDINE', carrierHint: 'MDM' }))
    expect(called()).toEqual(['YALIDINE'])
  })

  it('retourné chez l’un, livré chez l’autre : le livré est retenu', async () => {
    connect({ YALIDINE: returned(), MDM: delivered({ externalParcelId: 'DLV-1', trackingNumber: 'DLV-1' }) })
    expect(await verifyClaimShipment(input())).toMatchObject({
      outcome: 'recorded', shipment: { provider: 'MDM', externalParcelId: 'DLV-1', verificationStatus: 'VERIFIED' },
    })
  })

  it('deux colis livrés : UNVERIFIED sans identifiant, motif distinct au journal', async () => {
    connect({ YALIDINE: delivered({ trackingNumber: 'yal-A' }), MDM: delivered({ trackingNumber: 'DLV-B' }) })
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({
      outcome:  'recorded',
      shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null, trackingNumber: null, deliveredAt: null, provider: 'YALIDINE' },
    })
    expect(h.log.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ reason: 'multiple_delivered' }))
  })

  it('deux colis livrés dont un porte le n° de suivi fourni : celui-là est retenu', async () => {
    connect({
      YALIDINE: delivered({ externalParcelId: 'yal-A', trackingNumber: 'yal-A' }),
      MDM:      delivered({ externalParcelId: 'DLV-B', trackingNumber: 'DLV-B' }),
    })
    const res = await verifyClaimShipment(input({ trackingNumber: 'DLV-B' }))
    expect(res).toMatchObject({ shipment: { provider: 'MDM', externalParcelId: 'DLV-B', verificationStatus: 'VERIFIED' } })
  })

  it('retourné chez l’un, l’autre en erreur : UNVERIFIED, réclamation créée', async () => {
    connect({ YALIDINE: returned(), MDM: failed() })
    expect(await verifyClaimShipment(input())).toMatchObject({
      outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null },
    })
  })

  it('retourné chez l’un, introuvable ailleurs : refus PARCEL_RETURNED', async () => {
    connect({ YALIDINE: returned(), MDM: notFound })
    expect(await verifyClaimShipment(input())).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
  })

  it('aucun résultat, sans erreur : PARCEL_NOT_FOUND', async () => {
    connect({ YALIDINE: notFound, MDM: notFound })
    expect(await verifyClaimShipment(input())).toMatchObject({
      shipment: { verificationStatus: 'PARCEL_NOT_FOUND', provider: 'YALIDINE', verifiedAt: expect.any(Date) },
    })
  })

  it('recherche tronquée seule : UNVERIFIED, réclamation créée sans colis', async () => {
    connect({ ECOTRACK: incomplete })
    expect(await verifyClaimShipment(input())).toMatchObject({
      outcome: 'recorded',
      shipment: { provider: 'ECOTRACK', verificationStatus: 'UNVERIFIED', externalParcelId: null, trackingNumber: null, verifiedAt: null },
    })
  })

  it('recherche tronquée chez l’un, colis livré chez l’autre : le colis livré est retenu', async () => {
    connect({ ECOTRACK: incomplete, MDM: delivered() })
    expect(await verifyClaimShipment(input())).toMatchObject({
      shipment: { provider: 'MDM', verificationStatus: 'VERIFIED', externalParcelId: 'PCL-1' },
    })
  })

  it('aucun résultat, avec une erreur : UNVERIFIED (l’échec de l’un n’interrompt pas l’autre)', async () => {
    connect({ YALIDINE: notFound, MDM: async () => { throw new Error('boom') } })
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED', provider: 'MDM' } })
    expect(called()).toEqual(['YALIDINE', 'MDM'])
  })

  it('identifiants illisibles chez l’un : l’autre interrogé, colis retenu', async () => {
    connect({ YALIDINE: notFound, MDM: delivered() })
    h.creds.mockImplementation(async (_v: string, p: string) =>
      p === 'YALIDINE' ? { ok: false, reason: 'unreadable' } : p === 'MDM' ? { ok: true, credentials: {} } : { ok: false, reason: 'not_connected' })
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
    expect(called()).toEqual(['MDM'])
  })

  it('clé refusée : seule l’intégration concernée est marquée « à reconnecter »', async () => {
    connect({ YALIDINE: failed('unauthorized'), ECOTRACK: notFound, MDM: delivered() })
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
    expect(h.mark).toHaveBeenCalledTimes(1)
    expect(h.mark).toHaveBeenCalledWith('vendor-1', 'YALIDINE')
  })

  it('téléphone exigé quand Yalidine n’est pas le premier connecté : refus, aucun appel', async () => {
    connect({ ZR_EXPRESS: delivered(), YALIDINE: notFound })
    for (const customerPhone of [null, '', '05 55 12']) {
      expect(await verifyClaimShipment(input({ customerPhone })))
        .toMatchObject({ outcome: 'blocked', code: 'CUSTOMER_PHONE_REQUIRED' })
    }
    expect(called()).toEqual([])
  })

  it('aucun transporteur connecté : skipped', async () => {
    connect({})
    expect(await verifyClaimShipment(input({ carrierHint: 'MDM' }))).toEqual({ outcome: 'skipped' })
  })
})

// ── Portail sans compte : colis relu par son n° de suivi ─────────────────────

describe('verifyClaimShipment, colis du portail', () => {
  const tracked = (o: Partial<OriginalShipment> = {}): TrackedShipmentLookup =>
    ({ status: 'found', shipment: { ...parcel(o), orderReference: null } })
  const trackedBy = () => h.keys.filter((k) => h.track[k].mock.calls.length > 0)
  /** Le portail met le n° de suivi à la place du n° de commande absent. */
  const portal = (provider: Provider, o: Parameters<typeof input>[0] = {}) =>
    input({ provider, orderId: 'TRK-1', trackingNumber: 'TRK-1', ...o })

  it.each(['ZR_EXPRESS', 'YALIDINE', 'GUEPEX', 'ZIMOU', 'ECOTRACK'] as const)(
    '%s : lu par son n° de suivi, jamais par le n° de commande', async (p) => {
      connect({ [p]: notFound })
      h.track[p].mockResolvedValue(tracked())
      expect(await verifyClaimShipment(portal(p))).toMatchObject({
        shipment: { provider: p, externalParcelId: 'PCL-1', trackingNumber: 'TRK-1', verificationStatus: 'VERIFIED', flags: [] },
      })
      expect(h.track[p]).toHaveBeenCalledWith({ p }, 'TRK-1', { signal: expect.any(AbortSignal) })
      expect(called()).toEqual([])
    })

  it.each(['NOEST', 'MDM', 'ECOM_DELIVERY', 'MAYSTRO'] as const)('%s : garde `findOriginalShipment`', async (p) => {
    connect({ [p]: delivered() })
    await verifyClaimShipment(portal(p))
    expect(called()).toEqual([p])
    expect(h.find[p]).toHaveBeenCalledWith({ p }, 'TRK-1', expect.objectContaining({ trackingNumber: 'TRK-1' }))
    expect(trackedBy()).toEqual([])
  })

  it('les autres transporteurs connectés gardent `findOriginalShipment`', async () => {
    connect({ ZR_EXPRESS: notFound, YALIDINE: notFound, ZIMOU: notFound })
    h.track.ZR_EXPRESS.mockResolvedValue({ status: 'not_found' })
    expect(await verifyClaimShipment(portal('ZR_EXPRESS')))
      .toMatchObject({ shipment: { provider: 'ZR_EXPRESS', verificationStatus: 'PARCEL_NOT_FOUND' } })
    expect(trackedBy()).toEqual(['ZR_EXPRESS'])
    expect(called()).toEqual(['YALIDINE', 'ZIMOU'])
  })

  it.each([
    ['API boutique (n° de suivi seul)',          { trackingNumber: 'TRK-1' }],
    ['société indiquée par le client',           { trackingNumber: 'TRK-1', carrierHint: 'ZR_EXPRESS' }],
    ['transporteur du portail sans n° de suivi', { provider: 'ZR_EXPRESS' as const, trackingNumber: '  ' }],
    ['transporteur du portail déconnecté',       { provider: 'ZIMOU' as const, trackingNumber: 'TRK-1' }],
  ])('%s : `findOriginalShipment`', async (_l, o) => {
    connect({ ZR_EXPRESS: delivered() })
    await verifyClaimShipment(input(o))
    expect(called()).toEqual(['ZR_EXPRESS'])
    expect(trackedBy()).toEqual([])
  })

  it.each([
    ['pas encore livré', { delivered: false, deliveredAt: null }, 'PARCEL_NOT_DELIVERED'],
    ['retourné',         { returned: true },                      'PARCEL_RETURNED'],
  ])('%s : refus gardé', async (_l, o, code) => {
    connect({ ZR_EXPRESS: notFound })
    h.track.ZR_EXPRESS.mockResolvedValue(tracked(o))
    expect(await verifyClaimShipment(portal('ZR_EXPRESS'))).toMatchObject({ outcome: 'blocked', code })
  })

  it('téléphone et produit toujours comparés', async () => {
    connect({ ZR_EXPRESS: notFound })
    h.track.ZR_EXPRESS.mockResolvedValue(tracked({
      customerPhones: ['0661000000'], productSkus: true, products: [{ productSku: 'A', productName: 'Sac' }],
    }))
    expect(await verifyClaimShipment(portal('ZR_EXPRESS', { productSku: 'B' })))
      .toMatchObject({ shipment: { verificationStatus: 'VERIFIED', flags: ['PHONE_MISMATCH', 'PRODUCT_NOT_MATCHED'] } })
  })

  it('erreur : UNVERIFIED sans colis, clé refusée « à reconnecter »', async () => {
    connect({ ZR_EXPRESS: notFound })
    h.track.ZR_EXPRESS.mockResolvedValue({ status: 'error', code: 'unauthorized' })
    expect(await verifyClaimShipment(portal('ZR_EXPRESS')))
      .toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null, trackingNumber: null } })
    expect(h.mark).toHaveBeenCalledWith('vendor-1', 'ZR_EXPRESS')
  })

  it('adaptateur qui lève : UNVERIFIED, aucune exception', async () => {
    connect({ ZR_EXPRESS: notFound })
    h.track.ZR_EXPRESS.mockRejectedValue(new Error('boom'))
    expect(await verifyClaimShipment(portal('ZR_EXPRESS'))).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
  })
})

// ── Budget ───────────────────────────────────────────────────────────────────

describe('budget de 10 s', () => {
  /** Ne répond jamais, même au signal d'abandon (pire cas). */
  const hang = () => new Promise<OriginalShipmentLookup>(() => {})

  async function timed(run: () => Promise<unknown>) {
    vi.useFakeTimers()
    const t0 = Date.now()
    let done = false
    const p = run().then((r) => { done = true; return r })
    await vi.advanceTimersByTimeAsync(CARRIER_SEARCH_TIMEOUT_MS - 1)
    const before = done
    await vi.advanceTimersByTimeAsync(1)
    const result = await p
    return { result, before, elapsed: Date.now() - t0 }
  }

  it('un transporteur lent ne fait pas dépasser 10 s ; le colis trouvé ailleurs est retenu', async () => {
    connect({ YALIDINE: hang, MDM: delivered() })
    const { result, before, elapsed } = await timed(() => verifyClaimShipment(input()))
    expect(before).toBe(false)
    expect(elapsed).toBe(CARRIER_SEARCH_TIMEOUT_MS)
    expect(result).toMatchObject({ shipment: { provider: 'MDM', verificationStatus: 'VERIFIED' } })
  })

  it('société indiquée lente : 5 s, puis les autres dans le temps restant, 10 s au total', async () => {
    vi.useFakeTimers()
    connect({ YALIDINE: hang, MDM: hang })
    const t0 = Date.now()
    const p = verifyClaimShipment(input({ carrierHint: 'YALIDINE' }))
    await vi.advanceTimersByTimeAsync(HINTED_CARRIER_TIMEOUT_MS - 1)
    expect(called()).toEqual(['YALIDINE'])
    await vi.advanceTimersByTimeAsync(1)
    expect(called()).toEqual(['YALIDINE', 'MDM'])
    await vi.advanceTimersByTimeAsync(CARRIER_SEARCH_TIMEOUT_MS - HINTED_CARRIER_TIMEOUT_MS)
    expect(await p).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(Date.now() - t0).toBe(CARRIER_SEARCH_TIMEOUT_MS)
    expect(h.log.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ reason: 'timeout' }))
  })

  it('signal d’abandon : budget entier sans société indiquée, 5 s pour elle, le reste pour les autres', async () => {
    const timeouts: number[] = []
    const real = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { timeouts.push(ms); return real(ms) })
    connect({ YALIDINE: notFound, MDM: delivered() })

    await verifyClaimShipment(input())
    expect(timeouts).toEqual([CARRIER_SEARCH_TIMEOUT_MS, CARRIER_SEARCH_TIMEOUT_MS])

    timeouts.length = 0
    await verifyClaimShipment(input({ carrierHint: 'YALIDINE' }))
    expect(timeouts[0]).toBe(HINTED_CARRIER_TIMEOUT_MS)
    expect(timeouts[1]).toBeGreaterThan(CARRIER_SEARCH_TIMEOUT_MS - HINTED_CARRIER_TIMEOUT_MS)
    expect(timeouts[1]).toBeLessThanOrEqual(CARRIER_SEARCH_TIMEOUT_MS)
  })

  it('un seul transporteur, même indiqué ou venu du portail : budget entier de 10 s, comme avant', async () => {
    const timeouts: number[] = []
    const real = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { timeouts.push(ms); return real(ms) })
    connect({ MDM: delivered() })
    await verifyClaimShipment(input())
    await verifyClaimShipment(input({ carrierHint: 'MDM' }))
    await verifyClaimShipment(input({ provider: 'MDM' }))
    expect(timeouts).toEqual([CARRIER_SEARCH_TIMEOUT_MS, CARRIER_SEARCH_TIMEOUT_MS, CARRIER_SEARCH_TIMEOUT_MS])
  })
})

describe('un seul transporteur : journal inchangé', () => {
  it('ni `searched`, ni `hint`, ni motif de règle', async () => {
    connect({ MDM: delivered() })
    await verifyClaimShipment(input({ carrierHint: 'MDM' }))
    expect(h.log.info).toHaveBeenCalledWith('delivery.claim_verification', {
      vendorId: 'vendor-1', provider: 'MDM', status: 'VERIFIED', flags: [],
    })
  })
})
