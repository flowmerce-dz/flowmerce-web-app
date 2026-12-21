// NOEST Express : adaptateur dédié (PAS une société Ecotrack), de bout en bout
// avec le code métier commun. Jamais d'appel réseau : `fetch` est remplacé par
// le faux serveur NOEST (fake-noest.ts) ; la base est en mémoire (fake-db.ts).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeNoest, FAKE_NOEST_GUID, FAKE_NOEST_TOKEN, noestOrder, type FakeNoestActivity } from './fake-noest'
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
vi.mock('@/lib/env', () => ({ env: { TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))

import { noestAdapter, NoestCredentialsSchema, NOEST_PENDING_VALIDATION_LABEL } from '@/lib/delivery/noest/adapter'
import { NOEST_API_BASE, NoestError, readDesks, resetNoestDesksCache, resetNoestLimiter } from '@/lib/delivery/noest/client'
import { noestReference } from '@/lib/delivery/noest/operations'
import { noestActivityToHistory, noestDelivery } from '@/lib/delivery/noest/shipments'
import { noestEventPhase } from '@/lib/delivery/noest/states'
import { parseNoestDate } from '@/lib/delivery/noest/dates'
import { ECOTRACK_COMPANIES } from '@/lib/delivery/ecotrack/companies'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { AVAILABLE_DELIVERY_PROVIDER_KEYS, DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import {
  availableActions,
  confirmManualStep,
  createOperation,
  prepareOperation,
  reconcileClaimOperations,
  retryParcelValidation,
} from '@/lib/delivery/operations'
import { verifyClaimShipment } from '@/lib/delivery/claim-verification'
import { refreshClaimParcels } from '@/lib/delivery/parcel-polling'
import { getClaimLogisticsView } from '@/lib/delivery/logistics-view'

const CREDS   = { apiToken: FAKE_NOEST_TOKEN, userGuid: FAKE_NOEST_GUID, selfValidate: false }
const SELF    = { ...CREDS, selfValidate: true }
const VENDOR  = 'vendorN'
const CLAIM   = 'clm_0000000000000000noes'
const PHONE   = '0555123456'
const ADDRESS = '12 rue des Oliviers'
let fake: ReturnType<typeof createFakeNoest>

const paths = () => fake.state.requests.map((r) => `${r.method} ${r.url.pathname}`)
const ev = (event_key: string | null, date: string, event = event_key ?? 'Événement'): FakeNoestActivity => ({ event_key, date, event })

/** Toutes les requêtes vers la base fixe, Bearer, jamais de secret dans l'URL. */
function expectOnlyNoest() {
  expect(fake.state.requests.length).toBeGreaterThan(0)
  for (const r of fake.state.requests) {
    expect(r.url.toString().startsWith(NOEST_API_BASE)).toBe(true)
    expect(r.headers.get('authorization')).toBe(`Bearer ${FAKE_NOEST_TOKEN}`)
    expect(r.url.toString()).not.toContain(FAKE_NOEST_TOKEN)
    expect(r.url.toString()).not.toContain(FAKE_NOEST_GUID)
  }
}

/** Aucun journal ne contient le token, le GUID, un téléphone ou une adresse. */
function expectCleanLogs() {
  const logged = JSON.stringify([h.mockLog.info.mock.calls, h.mockLog.warn.mock.calls, h.mockLog.error.mock.calls])
  for (const secret of [FAKE_NOEST_TOKEN, FAKE_NOEST_GUID, PHONE, '0661000000', '0770000000', ADDRESS]) {
    expect(logged).not.toContain(secret)
  }
}

function connect(creds = CREDS) {
  h.mockCreds.mockImplementation(async (_vendorId: string, provider: string) =>
    provider === 'NOEST' ? { ok: true, credentials: creds } : { ok: false, reason: 'not_connected' })
}

beforeEach(() => {
  vi.clearAllMocks()
  resetNoestLimiter()
  resetNoestDesksCache()
  h.db = createFakeDb()
  fake = createFakeNoest()
  vi.stubGlobal('fetch', vi.fn(fake.fetch))
  connect()
  h.mockMarkUnverified.mockResolvedValue(undefined)
  h.mockRateLimit.mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// ── Enregistrement ───────────────────────────────────────────────────────────

describe('enregistrement', () => {
  it('catalogue : NOEST Express proposé, avec son logo (fond carré propre)', () => {
    expect(DELIVERY_PROVIDERS.NOEST).toMatchObject({
      label: 'NOEST Express', available: true, logo: { src: '/logos/carriers/noest.png', bleed: true },
    })
    expect(AVAILABLE_DELIVERY_PROVIDER_KEYS).toContain('NOEST')
  })

  it('adaptateur dédié, absent de la liste Ecotrack ; capacités demandées', () => {
    expect(DELIVERY_ADAPTERS.NOEST).toBe(noestAdapter)
    expect(DELIVERY_ADAPTERS.ECOTRACK).not.toBe(noestAdapter)
    expect(ECOTRACK_COMPANIES.some((c) => /noest/i.test(`${c.key} ${c.name} ${c.host}`))).toBe(false)
    expect({ ...noestAdapter.capabilities }).toEqual({
      verifyShipment: true, exchange: true, refund: true, repairPickup: true,
      resend: true, autoWebhook: false, polling: true,
    })
    expect(noestAdapter.parcelManualSteps).toEqual({ REFUND: 'REFUND_PAID', EXCHANGE: 'PRODUCT_RECEIVED' })
    expect(noestAdapter.webhook).toBeUndefined()
    expect(noestAdapter.historyBatchSize).toBe(50)
    expect(noestAdapter.noOperationLookup).toBe(true)
  })

  it('identifiants : token et GUID requis, aucun format imposé au GUID, case décochée par défaut', () => {
    expect(NoestCredentialsSchema.parse({ apiToken: ' t ', userGuid: ' n’importe quoi 123 ' }))
      .toEqual({ apiToken: 't', userGuid: 'n’importe quoi 123', selfValidate: false })
    expect(NoestCredentialsSchema.parse({ apiToken: 't', userGuid: 'g', selfValidate: 'on' }).selfValidate).toBe(true)
    expect(NoestCredentialsSchema.safeParse({ apiToken: 't', userGuid: '' }).success).toBe(false)
    expect(NoestCredentialsSchema.safeParse({ apiToken: '', userGuid: 'g' }).success).toBe(false)
  })

  it('affichage : secrets masqués, GUID « vérifié au premier envoi »', () => {
    const shown = JSON.stringify(noestAdapter.display(CREDS))
    expect(shown).not.toContain(FAKE_NOEST_TOKEN)
    expect(shown).not.toContain(FAKE_NOEST_GUID)
    expect(shown).toContain('vérifié au premier envoi')
  })
})

// ── Connexion (GET /fees) ────────────────────────────────────────────────────

describe('connexion', () => {
  it('GET /fees, Bearer, aucun GUID envoyé', async () => {
    expect(await noestAdapter.verify(CREDS)).toEqual({ ok: true, accountName: null })
    expect(paths()).toEqual(['GET /api/public/fees'])
    expect(fake.state.requests[0].body).toBeNull()
    expectOnlyNoest()
  })

  it('token refusé (401 Unauthenticated) : invalid_key', async () => {
    expect(await noestAdapter.verify({ ...CREDS, apiToken: 'mauvais' })).toMatchObject({ ok: false, reason: 'invalid_key' })
  })

  it('erreur en HTTP 200 (success: false, message seul) : jamais un succès', async () => {
    fake.program('fees', { status: 200, body: { success: false, message: 'Compte suspendu' } })
    expect(await noestAdapter.verify(CREDS)).toMatchObject({ ok: false, reason: 'unexpected' })
  })

  it('erreur en HTTP 200 avec code + message : code lu, motif sans secret', async () => {
    fake.program('fees', { status: 200, body: { success: false, code: 'account_suspended', message: `Compte ${FAKE_NOEST_GUID} suspendu` } })
    const { noestRequest } = await import('@/lib/delivery/noest/client')
    const err = await noestRequest('fees', { apiToken: FAKE_NOEST_TOKEN, userGuid: FAKE_NOEST_GUID }).catch((e: NoestError) => e) as NoestError
    expect(err).toBeInstanceOf(NoestError)
    expect(err).toMatchObject({ code: 'unexpected', status: 200, apiCode: 'account_suspended', refused: true, duplicate: false })
    expect(err.detail).not.toContain(FAKE_NOEST_GUID)
  })
})

// ── Vérification du colis d'origine ──────────────────────────────────────────

const verify = (o: { orderId?: string; trackingNumber?: string | null; phone?: string | null } = {}) =>
  verifyClaimShipment({
    vendorId: VENDOR, orderId: o.orderId ?? 'CMD-1', customerPhone: o.phone === undefined ? PHONE : o.phone,
    productSku: null, productName: 'Nike Air Max 42', trackingNumber: o.trackingNumber, orderDate: null,
  })

describe('vérification', () => {
  it('livred : VERIFIED, date = celle de l’événement en heure d’Alger', async () => {
    fake.state.orders.push(noestOrder({ tracking: 'NSTA' }, [ev('upload', '2026-12-01 09:00:00'), ev('livred', '2026-12-06 15:00:00')]))
    const res = await verify({ trackingNumber: ' NSTA ' })
    expect(res).toMatchObject({
      outcome: 'recorded',
      shipment: {
        provider: 'NOEST', externalParcelId: 'NSTA', trackingNumber: 'NSTA', verificationStatus: 'VERIFIED',
        deliveredAt: new Date('2026-12-06T14:00:00Z'), flags: [],
      },
    })
    expect(paths()).toEqual(['POST /api/public/get/trackings/info'])
    expect(fake.state.requests[0].body).toEqual({ trackings: ['NSTA'] })
    expectOnlyNoest()
    expectCleanLogs()
  })

  it('livre (autre clé) : VERIFIED aussi', async () => {
    fake.state.orders.push(noestOrder({ tracking: 'NSTB' }, [ev('livre', '2026-12-06 10:00:00')]))
    expect(await verify({ trackingNumber: 'NSTB' })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', deliveredAt: new Date('2026-12-06T09:00:00Z') } })
  })

  it('versement après la livraison : toujours livré, date de la livraison', async () => {
    fake.state.orders.push(noestOrder({ tracking: 'NSTC' }, [
      ev('livred', '2026-12-06 15:00:00'), ev('verssement_admin_cust', '2026-12-09 11:00:00'),
    ]))
    expect(await verify({ trackingNumber: 'NSTC' })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', deliveredAt: new Date('2026-12-06T14:00:00Z') } })
  })

  it('retour après la livraison : UNVERIFIED, traitement manuel, jamais VERIFIED', async () => {
    fake.state.orders.push(noestOrder({ tracking: 'NSTD' }, [
      ev('livred', '2026-12-06 15:00:00'), ev('return_asked_by_customer', '2026-12-07 10:00:00'),
    ]))
    const res = await verify({ trackingNumber: 'NSTD' })
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: 'NSTD', flags: [] } })
  })

  it('fuseau : minuit et demi à Alger = 23 h 30 UTC la veille', () => {
    expect(parseNoestDate('2026-12-06 00:30:00')).toEqual(new Date('2026-12-05T23:30:00Z'))
    expect(parseNoestDate('2026-12-15T14:17:02.000000Z')).toEqual(new Date('2026-12-15T14:17:02Z'))
    expect(parseNoestDate('2026-02-30 10:00:00')).toBeNull()
    expect(noestDelivery([{ key: 'livred', label: null, date: '2026-12-06 00:30:00' }]))
      .toEqual({ kind: 'delivered', at: new Date('2026-12-05T23:30:00Z') })
  })

  it('téléphone différent (phone et phone_2) : PHONE_MISMATCH, comme les autres transporteurs', async () => {
    fake.state.orders.push(noestOrder({ tracking: 'NSTE', phone: '0661000000', phone_2: '0770000000' }, [ev('livred', '2026-12-06 15:00:00')]))
    expect(await verify({ trackingNumber: 'NSTE' })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', flags: ['PHONE_MISMATCH'] } })
    expectCleanLogs()
  })

  it('téléphone de la réclamation = phone_2, après normalisation : aucun signalement', async () => {
    fake.state.orders.push(noestOrder({ tracking: 'NSTF', phone: '0661000000', phone_2: '0555 12 34 56' }, [ev('livred', '2026-12-06 15:00:00')]))
    expect(await verify({ trackingNumber: 'NSTF', phone: '+213 555 12 34 56' })).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', flags: [] } })
  })

  it('tracking absent (formulaire hébergé ou API boutique) : acceptée « non vérifiée », aucun appel', async () => {
    for (const trackingNumber of [null, undefined, '   ']) {
      const res = await verify({ trackingNumber })
      expect(res).toMatchObject({
        outcome: 'recorded',
        shipment: { provider: 'NOEST', verificationStatus: 'UNVERIFIED', externalParcelId: null, trackingNumber: null, flags: [] },
      })
    }
    expect(fake.state.requests).toHaveLength(0)
  })

  it('référence différente du n° de commande : non vérifiée + REFERENCE_MISMATCH, pas de refus', async () => {
    fake.state.orders.push(noestOrder({ tracking: 'NSTG', reference: 'CMD-2' }, [ev('livred', '2026-12-06 15:00:00')]))
    const res = await verify({ orderId: 'CMD-1', trackingNumber: 'NSTG' })
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: 'NSTG', flags: ['REFERENCE_MISMATCH'] } })
  })

  it('n° inconnu (« Trackings non trouvés ») : PARCEL_NOT_FOUND', async () => {
    expect(await verify({ trackingNumber: 'NSTZZZ' })).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND', externalParcelId: null } })
  })

  it('erreur en HTTP 200 au suivi : UNVERIFIED, n° jamais retenu', async () => {
    fake.program('get/trackings/info', { status: 200, body: { success: false, message: 'Erreur interne' } })
    expect(await verify({ trackingNumber: 'NSTA' })).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: null } })
  })

  it('pas encore livré : refus PARCEL_NOT_DELIVERED ; retour sans livraison : PARCEL_RETURNED', async () => {
    fake.state.orders.push(
      noestOrder({ tracking: 'NSTH' }, [ev('fdr_activated', '2026-12-06 10:00:00')]),
      noestOrder({ tracking: 'NSTI' }, [ev('return_asked_by_hub', '2026-12-06 10:00:00')]),
    )
    expect(await verify({ trackingNumber: 'NSTH' })).toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
    expect(await verify({ trackingNumber: 'NSTI' })).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
  })
})

// ── États ────────────────────────────────────────────────────────────────────

describe('états', () => {
  it('événement inconnu ou ambigu : conservé, sans changer l’état', () => {
    const history = noestActivityToHistory([
      { key: 'customer_validation', label: 'Validé', date: '2026-12-15 10:00:00' },
      { key: 'evenement_jamais_vu', label: 'Nouveau', date: '2026-12-15 11:00:00' },
      { key: 'edit_price', label: 'Prix modifié', date: '2026-12-15 12:00:00' },
      { key: null, label: 'Sans clé', date: '2026-12-15 13:00:00' },
    ])
    expect(history.map((e) => [e.rawStatus, !!e.keepState])).toEqual([
      ['customer_validation', false], ['evenement_jamais_vu', true], ['edit_price', true], ['Sans clé', true],
    ])
    expect(noestEventPhase('evenement_jamais_vu')).toBe('UNKNOWN')
  })

  it('pickup_picked_recu = revenu chez le marchand ; livré d’un colis retour = en route', () => {
    expect(noestEventPhase('pickup_picked_recu', 'RETURN')).toBe('BACK_TO_VENDOR')
    expect(noestEventPhase('livred', 'RETURN')).toBe('IN_TRANSIT')
    expect(noestEventPhase('livred', 'NEW')).toBe('DELIVERED')
    expect(noestEventPhase(null)).toBe('CREATED')
  })

  it('bureaux : seul le champ `code` (1A) est retenu, jamais la clé (01A)', () => {
    const desks = readDesks({ '01A': { code: '1A', name: 'Adrar' }, '16A': { code: '16A', name: 'Alger' }, 'X': { name: 'sans code' } })
    expect(desks.map((d) => [d.code, d.wilayaId])).toEqual([['1A', 1], ['16A', 16]])
  })
})

// ── Opérations ───────────────────────────────────────────────────────────────

describe('opérations : de bout en bout avec le code métier commun', () => {
  let original: ReturnType<typeof noestOrder>
  function seed(aiDecision: string, creds = CREDS, info: Partial<ReturnType<typeof noestOrder>['OrderInfo']> = {}) {
    connect(creds)
    original = noestOrder(info, [ev('livred', '2026-12-06 15:00:00')])
    fake.state.orders.push(original)
    h.db.t.integrations.push({ id: 'intN', vendorId: VENDOR, provider: 'NOEST', isActive: true, carrierKey: null })
    h.db.t.claims.push({
      id: CLAIM, vendorId: VENDOR, status: 'APPROVED', aiDecision, customerName: 'Ahmed Benali', customerPhone: PHONE,
      mlInput: { Return_Reason: 'Produit défectueux' }, description: '', prediction: { productPrice: 8900 },
      shipment: { provider: 'NOEST', externalParcelId: original.OrderInfo.tracking, matchedProductSku: null, verificationStatus: 'VERIFIED' },
    })
  }
  const claimRow = async () => (await h.db.prisma.claim.findUnique({ where: { id: CLAIM } }))! as never
  const created = () => fake.state.orders.at(-1)!.OrderInfo.tracking

  it('échange : stop desk présélectionné parmi les bureaux de la wilaya, montant verrouillé à 0', async () => {
    seed('Exchange')
    expect(availableActions(await claimRow(), true)).toEqual(['EXCHANGE'])
    const prep = await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')
    expect(prep).toMatchObject({
      ok: true,
      draft: {
        followUpStep: 'PRODUCT_RECEIVED', amounts: { VENDOR: 0, CUSTOMER: 0 }, amountEditable: false, estimatedFees: null,
        deliveryMode: { value: 'STOP_DESK', desk: null, desks: [{ code: '16A' }, { code: '16B' }] },
      },
    })
    // Bureau d'une autre wilaya jamais proposé.
    expect(prep.ok && prep.draft.deliveryMode?.desks?.some((d) => d.code === '1A')).toBe(false)
    expect(paths()).toEqual(['POST /api/public/get/trackings/info', 'GET /api/public/desks'])
  })

  it('aucun bureau dans la wilaya : domicile présélectionné', async () => {
    seed('Exchange', CREDS, { wilaya_id: 5 })
    expect(await prepareOperation(VENDOR, CLAIM, 'EXCHANGE')).toMatchObject({ ok: true, draft: { deliveryMode: { value: 'HOME', desks: [] } } })
  })

  it('échange en stop desk (16A) : type 2, montant 0, station_code = code ; enregistré AVANT valid/order', async () => {
    seed('Exchange')
    fake.state.onValidate = (tracking) => {
      // Le colis est déjà en base, à l'état « à valider », quand valid/order part.
      expect(h.db.t.parcels).toMatchObject([{ externalParcelId: tracking, rawStateName: 'upload' }])
    }
    const res = await createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
      deliveryMode: 'STOP_DESK', stationCode: '16A',
    })
    expect(res).toEqual({ ok: true, operationId: expect.any(String) })
    expect(fake.state.created).toHaveLength(1)
    const body = fake.state.created[0]
    expect(body).toMatchObject({
      user_guid: FAKE_NOEST_GUID, reference: `FLW-${CLAIM}-ECH`, type_id: 2, montant: 0, stop_desk: 1, station_code: '16A',
      client: 'Ahmed Benali', phone: PHONE, adresse: ADDRESS, wilaya_id: 16, commune: 'Bir Mourad Raïs',
    })
    expect(body).not.toHaveProperty('remboursement')
    expect(fake.state.validated).toEqual([created()])
    expect(h.db.t.operations).toMatchObject([{ provider: 'NOEST', type: 'EXCHANGE', requestStatus: 'CREATED', manualStep: 'PRODUCT_RECEIVED', errorMessage: null }])
    expect(h.db.t.parcels).toMatchObject([{ role: 'NEW', externalParcelId: created(), rawStateName: 'customer_validation' }])
    expectOnlyNoest()
    expectCleanLogs()
  })

  it('montant ≠ 0 pour un échange : refusé avant tout appel de création', async () => {
    seed('Exchange')
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 500, feePayer: 'CUSTOMER', deliveryMode: 'HOME' })
    expect(res.ok).toBe(false)
    expect(fake.state.created).toHaveLength(0)
  })

  it('« 01A » (clé de /desks) : refusé par le serveur, jamais envoyé à NOEST', async () => {
    seed('Exchange')
    const res = await createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
      deliveryMode: 'STOP_DESK', stationCode: '01A',
    })
    expect(res).toMatchObject({ ok: false, code: 'invalid' })
    expect(paths()).not.toContain('POST /api/public/create/order')
    expect(h.db.t.operations).toHaveLength(0)
  })

  it('bureau d’une autre wilaya (1A pour la wilaya 16) : refusé', async () => {
    seed('Exchange')
    const res = await createOperation({
      vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR',
      deliveryMode: 'STOP_DESK', stationCode: '1A',
    })
    expect(res).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('wilaya') })
    expect(fake.state.created).toHaveLength(0)
  })

  it('stop desk sans bureau choisi : refusé', async () => {
    seed('Exchange')
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'STOP_DESK' }))
      .toMatchObject({ ok: false, code: 'invalid' })
  })

  it('remboursement : pick-up (type 3) à domicile, montant 0 chez NOEST, argent rendu à la main', async () => {
    seed('Refund')
    const prep = await prepareOperation(VENDOR, CLAIM, 'REFUND')
    expect(prep).toMatchObject({ ok: true, draft: { followUpStep: 'REFUND_PAID', amounts: { VENDOR: 8900 } } })
    expect(prep.ok && prep.draft.deliveryMode).toBeFalsy()
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REFUND', amount: 8900, feePayer: 'VENDOR' })
    expect(res.ok).toBe(true)
    expect(fake.state.created[0]).toMatchObject({ type_id: 3, montant: 0, stop_desk: 0, reference: `FLW-${CLAIM}-RMB` })
    expect(fake.state.created[0]).not.toHaveProperty('remboursement')
    expect(fake.state.created[0]).not.toHaveProperty('station_code')
    expect(h.db.t.operations[0]).toMatchObject({ amount: 8900, manualStep: 'REFUND_PAID' })
    expect(h.db.t.parcels).toMatchObject([{ role: 'RETURN' }])
  })

  it('réparation : pick-up (3) puis renvoi (1) à 0 DA, domicile possible', async () => {
    seed('Repair')
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_PICKUP', amount: 0, feePayer: 'VENDOR' }))
      .toMatchObject({ ok: true })
    const pickup = created()
    // Produit récupéré, reçu par le marchand : étape 1 terminée.
    fake.state.orders.at(-1)!.activity.push(ev('pickedup', '2026-12-16 10:00:00'), ev('pickup_picked_recu', '2026-12-17 10:00:00'))
    expect((await refreshClaimParcels(CLAIM)).transitions).toMatchObject([{ type: 'REPAIR_PICKUP', to: 'COMPLETED' }])
    expect(h.db.t.parcels.find((p) => p.externalParcelId === pickup)).toMatchObject({ rawStateName: 'pickup_picked_recu' })

    expect(availableActions(await claimRow(), true)).toEqual(['REPAIR_RESEND'])
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'REPAIR_RESEND', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' }))
      .toMatchObject({ ok: true })
    expect(fake.state.created.map((c) => [c.type_id, c.montant, c.stop_desk])).toEqual([[3, 0, 0], [1, 0, 0]])
  })

  it('« Je valide moi-même » : aucun valid/order, colis « À valider dans NOEST », pas de relance proposée', async () => {
    seed('Exchange', SELF)
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' }))
      .toMatchObject({ ok: true })
    expect(paths()).not.toContain('POST /api/public/valid/order')
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'upload' }])
    const view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ canRetryValidation: false, errorMessage: null })
    expect(view.operations[0].parcels[0]).toMatchObject({ stateLabel: NOEST_PENDING_VALIDATION_LABEL })
  })

  it('échec de validation : colis gardé, message, relance de la validation SEULE', async () => {
    seed('Exchange')
    fake.program('valid/order', { status: 500, body: { message: 'Server Error' } })
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' })
    expect(res).toMatchObject({ ok: true })
    const tracking = created()
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'CREATED', errorMessage: expect.stringContaining('pas encore validé') })
    expect(h.db.t.parcels).toMatchObject([{ externalParcelId: tracking, rawStateName: 'upload' }])

    let view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ canRetryValidation: true })

    expect(await retryParcelValidation({ vendorId: VENDOR, claimId: CLAIM, operationId: h.db.t.operations[0].id })).toEqual({ ok: true })
    expect(fake.state.created).toHaveLength(1)
    expect(fake.state.validated).toEqual([tracking])
    expect(h.db.t.operations[0]).toMatchObject({ errorMessage: null })
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'customer_validation' }])
    view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ canRetryValidation: false })

    // Déjà validé : rien à relancer.
    expect(await retryParcelValidation({ vendorId: VENDOR, claimId: CLAIM, operationId: h.db.t.operations[0].id }))
      .toMatchObject({ ok: false, code: 'already' })
    // Autre marchand : refusé.
    expect(await retryParcelValidation({ vendorId: 'intrus', claimId: CLAIM, operationId: h.db.t.operations[0].id }))
      .toMatchObject({ ok: false, code: 'not_allowed' })
    expectCleanLogs()
  })

  it('« Commande déjà validée » (422) à la validation : succès', async () => {
    seed('Exchange')
    fake.program('valid/order', { status: 422, body: { success: false, code: 'already_validated', message: 'Commande déjà validée' } })
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' }))
      .toMatchObject({ ok: true })
    expect(h.db.t.operations[0]).toMatchObject({ errorMessage: null })
    expect(h.db.t.parcels).toMatchObject([{ rawStateName: 'customer_validation' }])
  })

  it('délai dépassé à la création : issue inconnue, jamais recréée, message « Prêt à expédier »', async () => {
    seed('Exchange')
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(20))
    fake.program('create/order', 'hang')
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' })
    vi.mocked(AbortSignal.timeout).mockRestore()
    const reference = noestReference(CLAIM, 'EXCHANGE')
    expect(res).toMatchObject({ ok: false, code: 'uncertain', error: expect.stringContaining('Prêt à expédier') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN', externalReference: reference })
    expect(h.db.t.operations[0].errorMessage).toContain(reference)
    const creates = () => paths().filter((p) => p === 'POST /api/public/create/order').length
    expect(creates()).toBe(1)

    // Nouvelle soumission : refusée ; vérification à l'ouverture : aucun appel, toujours UNKNOWN.
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' }))
      .toMatchObject({ ok: false })
    const before = fake.state.requests.length
    expect(await reconcileClaimOperations(VENDOR, CLAIM)).toEqual([])
    expect(fake.state.requests.length).toBe(before)
    expect(creates()).toBe(1)
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN' })
    expect(availableActions(await claimRow(), true)).toEqual([])

    const view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ uncertain: true, uncertainNote: expect.stringContaining(reference) })
  })

  it('« Colis déja existant » sans tracking connu : issue inconnue, jamais recréée', async () => {
    seed('Exchange')
    fake.program('create/order', { status: 200, body: { success: false, message: 'Colis déja existant' } })
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' })
    expect(res).toMatchObject({ ok: false, code: 'uncertain', error: expect.stringContaining('Prêt à expédier') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'UNKNOWN' })
    expect(h.db.t.parcels).toHaveLength(0)
    expect(await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' }))
      .toMatchObject({ ok: false })
    expect(paths().filter((p) => p === 'POST /api/public/create/order')).toHaveLength(1)
  })

  it('refus explicite en HTTP 200 (code de station) : FAILED, relance possible', async () => {
    seed('Exchange')
    fake.program('create/order', { status: 200, body: { success: false, message: 'Il faut choisir un code de station valide.' } })
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' })
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('code de station valide') })
    expect(h.db.t.operations[0]).toMatchObject({ requestStatus: 'FAILED' })
    expect(availableActions(await claimRow(), true)).toEqual(['EXCHANGE'])
  })

  it('colis d’origine illisible (adresse absente) : aucune création, traitement manuel', async () => {
    seed('Exchange', CREDS, { adresse: null })
    const res = await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' })
    expect(res).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('vous-même') })
    expect(fake.state.created).toHaveLength(0)
  })

  it('suivi : événement inconnu conservé sans changer l’état ; échange terminé seulement à « Produit reçu »', async () => {
    seed('Exchange')
    await createOperation({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR', deliveryMode: 'HOME' })
    const tracking = created()
    const order = fake.state.orders.at(-1)!
    order.activity.push(
      ev('customer_validation', '2026-12-15 10:05:00'),
      ev('fdr_activated', '2026-12-16 09:00:00'),
      ev('evenement_jamais_vu', '2026-12-16 12:00:00'),
    )
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.parcels).toMatchObject([{ externalParcelId: tracking, rawStateName: 'fdr_activated' }])
    expect(h.db.t.parcelEvents.map((e) => e.stateName)).toContain('evenement_jamais_vu')
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'IN_PROGRESS' })

    // Livré : l'ancien produit n'est PAS tenu pour revenu, l'échange reste en cours.
    order.activity.push(ev('livred', '2026-12-17 15:00:00'))
    h.mockRateLimit.mockResolvedValue(true)
    await refreshClaimParcels(CLAIM)
    expect(h.db.t.operations[0]).toMatchObject({ logisticStatus: 'IN_PROGRESS', manualConfirmedAt: null })
    const view = await getClaimLogisticsView(CLAIM, VENDOR)
    expect(view.operations[0]).toMatchObject({ canConfirm: true, manualStep: 'PRODUCT_RECEIVED' })

    expect(await confirmManualStep({ vendorId: VENDOR, userId: 'u1', claimId: CLAIM, operationId: h.db.t.operations[0].id })).toMatchObject({ ok: true })
    expect((await getClaimLogisticsView(CLAIM, VENDOR)).operations[0]).toMatchObject({ logisticStatus: 'COMPLETED' })
  })

  it('suivi par lots de 50 au plus', async () => {
    const trackings = Array.from({ length: 51 }, (_, i) => `NSTL${i}`)
    await expect(noestAdapter.fetchParcelHistories!(CREDS, trackings)).rejects.toBeInstanceOf(NoestError)
    expect(fake.state.requests).toHaveLength(0)
  })
})
