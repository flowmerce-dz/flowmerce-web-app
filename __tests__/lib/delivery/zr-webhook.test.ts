import { describe, it, expect, beforeEach, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { createFakeDb, type FakeDb } from './fake-db'
import { FAKE_WEBHOOK_SECRET } from './fake-zr'

const h = vi.hoisted(() => ({
  db:      null as unknown as FakeDb,
  mockEnv: {} as Record<string, unknown>,
  mockLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/env', () => ({ env: h.mockEnv }))
vi.mock('@/lib/prisma', () => ({ get prisma() { return h.db.prisma } }))
vi.mock('@/lib/logger', () => ({ log: h.mockLog }))

import { encrypt } from '@/lib/crypto/encryption'
import { signSvix, verifySvixSignature } from '@/lib/delivery/svix'
import { webhookSecretContext } from '@/lib/delivery/tracking-webhooks'
import { handleZrWebhook } from '@/lib/delivery/zr-express/webhook-handler'

const NOW    = new Date('2026-12-06T12:00:00Z')
const TS     = String(Math.floor(NOW.getTime() / 1000))
const VENDOR = 'vendorA'
const INT_ID = 'cmintegration000000001'

// Corps réaliste : contient des données client, qui ne doivent jamais être journalisées.
function event(o: { parcelId?: string; state?: string | null; isReturn?: boolean; at?: string; type?: string } = {}) {
  return JSON.stringify({
    eventType:  o.type ?? 'parcel.state.updated',
    occurredAt: '2026-12-06T11:59:00Z',
    data: {
      id:                o.parcelId ?? 'zr-new-1',
      trackingNumber:    'NEW-1',
      externalId:        'ALM-2026-000250',
      isReturn:          o.isReturn ?? false,
      lastStateUpdateAt: o.at ?? '2026-12-06T11:58:00.1234567',
      state:             o.state === null ? null : { id: 's1', name: o.state ?? 'en_livraison', description: 'En livraison' },
      customer:          { name: 'Client Réel', phone: '+213555123456' },
    },
  })
}

function headers(body: string, o: { svixId?: string; secret?: string; ts?: string; header?: string | null } = {}) {
  const id = o.svixId ?? `msg_${randomBytes(6).toString('hex')}`
  const ts = o.ts ?? TS
  const hdrs = new Headers({
    'svix-id':        id,
    'svix-timestamp': ts,
    'svix-signature': `v1,${signSvix(o.secret ?? FAKE_WEBHOOK_SECRET, id, ts, body)}`,
  })
  // En-tête posé par ZR à la demande de Flowmerce : simple contrôle de cohérence.
  if (o.header !== null) hdrs.set('x-flowmerce-integration', o.header ?? INT_ID)
  return hdrs
}

/** Livraison à `/api/webhooks/zr/<urlId>` (INT_ID par défaut). */
const deliver = (body: string, o: Parameters<typeof headers>[1] & { urlId?: string } = {}) =>
  handleZrWebhook({ integrationId: o.urlId ?? INT_ID, headers: headers(body, o), rawBody: body, now: NOW })

function seedOperation(type = 'EXCHANGE') {
  h.db.t.claims.push({ id: 'clm1', vendorId: VENDOR })
  h.db.t.operations.push({
    id: 'op1', claimId: 'clm1', provider: 'ZR_EXPRESS', type, requestStatus: 'CREATED', logisticStatus: 'CREATED',
    amount: 0, feePayer: 'VENDOR', updatedAt: NOW,
  })
  h.db.t.parcels.push(
    { id: 'pc-new', operationId: 'op1', role: 'NEW', externalParcelId: 'zr-new-1', trackingNumber: 'NEW-1', rawStateName: null, isReturn: false, lastEventAt: null },
    { id: 'pc-ret', operationId: 'op1', role: 'RETURN', externalParcelId: 'zr-ret-1', trackingNumber: 'RET-1', rawStateName: null, isReturn: true, lastEventAt: null },
  )
}

const allLogged = () =>
  JSON.stringify([...h.mockLog.info.mock.calls, ...h.mockLog.warn.mock.calls, ...h.mockLog.error.mock.calls])

beforeEach(() => {
  vi.clearAllMocks()
  h.mockEnv.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  h.db = createFakeDb()
  h.db.t.integrations.push({
    id: INT_ID, vendorId: VENDOR, provider: 'ZR_EXPRESS', isActive: true,
    webhookSecret: encrypt(FAKE_WEBHOOK_SECRET, webhookSecretContext(VENDOR, 'ZR_EXPRESS')),
  })
})

describe('signature Svix (vérification native)', () => {
  const body = '{"a":1}'
  const sig  = (b = body, ts = TS) => `v1,${signSvix(FAKE_WEBHOOK_SECRET, 'msg_1', ts, b)}`
  const v = (o: Partial<{ signature: string; timestamp: string; body: string }> = {}) =>
    verifySvixSignature(FAKE_WEBHOOK_SECRET, { id: 'msg_1', timestamp: o.timestamp ?? TS, signature: o.signature ?? sig() }, o.body ?? body, NOW)

  it('valide', () => expect(v()).toEqual({ ok: true }))
  it('plusieurs signatures (rotation) : une seule valide suffit', () =>
    expect(v({ signature: `v1,AAAA ${sig()}` })).toEqual({ ok: true }))
  it('corps modifié → refusée', () => expect(v({ body: '{"a":2}' })).toMatchObject({ ok: false, reason: 'bad_signature' }))
  it('autre secret → refusée', () => {
    const other = 'whsec_' + Buffer.from('another-secret-key-000000000000').toString('base64')
    expect(verifySvixSignature(other, { id: 'msg_1', timestamp: TS, signature: sig() }, body, NOW).ok).toBe(false)
  })
  it('horodatage hors tolérance (5 min) → refusée', () => {
    const old = String(Number(TS) - 301)
    expect(v({ timestamp: old, signature: sig(body, old) })).toMatchObject({ ok: false, reason: 'expired' })
    const ok = String(Number(TS) - 299)
    expect(v({ timestamp: ok, signature: sig(body, ok) })).toEqual({ ok: true })
  })
  it('version inconnue ou en-têtes manquants → refusée', () => {
    expect(v({ signature: sig().replace('v1,', 'v2,') }).ok).toBe(false)
    expect(verifySvixSignature(FAKE_WEBHOOK_SECRET, { id: null, timestamp: TS, signature: sig() }, body, NOW).ok).toBe(false)
  })
})

describe('webhook ZR', () => {
  it('signature invalide → 401, aucune écriture', async () => {
    seedOperation()
    const body = event()
    const other = 'whsec_' + Buffer.from('attacker-secret-key-0000000000').toString('base64')
    expect(await deliver(body, { secret: other })).toEqual({ status: 401, outcome: 'unauthorized' })
    expect(h.db.businessWrites()).toBe(3) // seed : 1 opération + 2 colis
  })

  it('corps modifié après signature → 401', async () => {
    seedOperation()
    const body = event()
    const res = await handleZrWebhook({ integrationId: INT_ID, headers: headers(body), rawBody: event({ state: 'livre' }), now: NOW })
    expect(res.status).toBe(401)
  })

  describe('intégration désignée par l’URL', () => {
    it('en-tête X-Flowmerce-Integration absent : traité normalement (l’URL suffit)', async () => {
      seedOperation()
      const res = await deliver(event(), { header: null })
      expect(res).toMatchObject({ status: 200, outcome: 'processed' })
    })

    it('en-tête présent et égal à l’id de l’URL : traité', async () => {
      seedOperation()
      expect(await deliver(event(), { header: INT_ID })).toMatchObject({ status: 200, outcome: 'processed' })
    })

    it('en-tête présent et différent de l’id de l’URL → 401, même signature valide, aucune écriture', async () => {
      seedOperation()
      const res = await deliver(event(), { header: 'cmautreintegration0001' })
      expect(res).toEqual({ status: 401, outcome: 'unauthorized' })
      expect((await deliver(event(), { header: '' })).status).toBe(401)
      expect(h.db.businessWrites()).toBe(3)
      expect(h.mockLog.warn).toHaveBeenCalledWith('delivery.webhook_rejected', { reason: 'integration_mismatch' })
    })

    it('id d’URL invalide, inconnu, ou intégration sans secret → 401', async () => {
      const body = event()
      expect((await deliver(body, { urlId: 'court', header: null })).status).toBe(401)
      expect((await deliver(body, { urlId: '..%2Fadmin0000000', header: null })).status).toBe(401)
      expect((await deliver(body, { urlId: 'cminconnue00000000000', header: null })).status).toBe(401)
      h.db.t.integrations[0].webhookSecret = null
      expect((await deliver(body)).status).toBe(401)
    })

    it('l’id n’est pas un secret : le connaître ne suffit pas, seule la signature compte', async () => {
      // Intégration B d’un autre marchand, avec son propre secret.
      const B = 'cmintegration000000002'
      const otherSecret = 'whsec_' + Buffer.from('vendor-b-secret-key-00000000000').toString('base64')
      h.db.t.integrations.push({
        id: B, vendorId: 'vendorB', provider: 'ZR_EXPRESS', isActive: true,
        webhookSecret: encrypt(otherSecret, webhookSecretContext('vendorB', 'ZR_EXPRESS')),
      })
      seedOperation()
      // Appel signé avec le secret de A, adressé à l’URL de B (en-tête cohérent) → refusé.
      expect((await deliver(event(), { urlId: B, header: B })).status).toBe(401)
      // Signé avec le bon secret de B : authentique, mais colis de A → inconnu, aucune écriture.
      expect(await deliver(event(), { urlId: B, header: null, secret: otherSecret }))
        .toEqual({ status: 200, outcome: 'unknown_parcel' })
      expect(h.db.businessWrites()).toBe(3)
    })
  })

  it('colis inconnu de Flowmerce → 200, aucune écriture (pas même le svix-id)', async () => {
    const res = await deliver(event({ parcelId: 'colis-hors-flowmerce' }))
    expect(res).toEqual({ status: 200, outcome: 'unknown_parcel' })
    expect(h.db.businessWrites()).toBe(0)
  })

  it('colis d’un autre marchand → traité comme inconnu', async () => {
    seedOperation()
    h.db.t.claims[0].vendorId = 'vendorB'
    expect((await deliver(event())).outcome).toBe('unknown_parcel')
    expect(h.db.t.webhookEvents).toHaveLength(0)
  })

  it('C9 : même identifiant chez un autre marchand ET chez un autre transporteur → seul le colis ZR de CE marchand est touché', async () => {
    seedOperation()
    // Identifiant identique, opération d'un autre marchand (insertion possible :
    // l'unicité n'est plus globale mais par opération).
    h.db.t.claims.push({ id: 'clmB', vendorId: 'vendorB' })
    h.db.t.operations.push({ id: 'opB', claimId: 'clmB', provider: 'ZR_EXPRESS', type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'CREATED', updatedAt: NOW })
    await h.db.prisma.deliveryParcel.create({ data: { operationId: 'opB', role: 'NEW', externalParcelId: 'zr-new-1', trackingNumber: 'X' } })
    // Et chez un autre transporteur, même marchand.
    h.db.t.claims.push({ id: 'clmY', vendorId: VENDOR })
    h.db.t.operations.push({ id: 'opY', claimId: 'clmY', provider: 'YALIDINE', type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'CREATED', updatedAt: NOW })
    await h.db.prisma.deliveryParcel.create({ data: { operationId: 'opY', role: 'NEW', externalParcelId: 'zr-new-1', trackingNumber: 'Y' } })

    expect((await deliver(event({ state: 'en_livraison' }))).outcome).toBe('processed')
    const byOp = (id: string) => h.db.t.parcels.find((p) => p.operationId === id && p.externalParcelId === 'zr-new-1')!
    expect(byOp('op1').rawStateName).toBe('en_livraison')
    expect(byOp('opB').rawStateName).toBeNull()
    expect(byOp('opY').rawStateName).toBeNull()
    // Unicité par (opération, identifiant) : un doublon dans la MÊME opération reste refusé.
    await expect(h.db.prisma.deliveryParcel.create({ data: { operationId: 'op1', role: 'NEW', externalParcelId: 'zr-new-1' } }))
      .rejects.toMatchObject({ code: 'P2002' })
  })

  it('colis connu → état brut, isReturn, lastEventAt mis à jour, historique, statut recalculé', async () => {
    seedOperation()
    const res = await deliver(event({ state: 'en_livraison' }))
    expect(res).toMatchObject({ status: 200, outcome: 'processed', transition: { operationId: 'op1', from: 'CREATED', to: 'IN_PROGRESS' } })
    expect(h.db.t.parcels[0]).toMatchObject({ rawStateName: 'en_livraison', isReturn: false })
    expect((h.db.t.parcels[0].lastEventAt as Date).toISOString()).toBe('2026-12-06T11:58:00.123Z')
    expect(h.db.t.parcelEvents).toEqual([expect.objectContaining({ parcelId: 'pc-new', stateName: 'en_livraison' })])
    expect(h.db.t.operations[0].logisticStatus).toBe('IN_PROGRESS')
    expect(h.db.t.webhookEvents).toHaveLength(1)
  })

  it('svix-id rejoué → traité une seule fois', async () => {
    seedOperation()
    const body = event({ state: 'en_livraison' })
    expect((await deliver(body, { svixId: 'msg_replay' })).outcome).toBe('processed')
    expect(await deliver(body, { svixId: 'msg_replay' })).toEqual({ status: 200, outcome: 'duplicate' })
    expect(h.db.t.parcelEvents).toHaveLength(1)
    expect(h.db.t.webhookEvents).toHaveLength(1)
  })

  it('échange terminé : nouveau livré ET retour revenu → une seule transition COMPLETED', async () => {
    seedOperation()
    await deliver(event({ state: 'livre' }))
    const res = await deliver(event({ parcelId: 'zr-ret-1', state: 'recupere_par_fournisseur', isReturn: true, at: '2026-12-06T11:59:00' }))
    expect(res).toMatchObject({ outcome: 'processed', transition: { to: 'COMPLETED', type: 'EXCHANGE' } })
    expect(h.db.t.operations[0].completedAt).toEqual(NOW)
    // Un nouvel événement sans changement : pas de seconde transition.
    expect(await deliver(event({ parcelId: 'zr-ret-1', state: 'reinjecte_dans_stock', at: '2026-12-06T11:59:30' })))
      .toMatchObject({ outcome: 'processed', transition: null })
  })

  it('échec : parcel.isReturn.updated sur le nouveau colis → FAILED', async () => {
    seedOperation()
    const res = await deliver(event({ type: 'parcel.isReturn.updated', state: null, isReturn: true }))
    expect(res).toMatchObject({ transition: { to: 'FAILED' } })
    expect(h.db.t.parcels[0]).toMatchObject({ isReturn: true, rawStateName: null })
  })

  it('état ZR inconnu → enregistré tel quel, rien ne casse', async () => {
    seedOperation()
    const res = await deliver(event({ state: 'etat_jamais_vu' }))
    expect(res).toMatchObject({ status: 200, outcome: 'processed', transition: { to: 'IN_PROGRESS' } })
    expect(h.db.t.parcels[0].rawStateName).toBe('etat_jamais_vu')
  })

  it('événement plus ancien que le dernier appliqué : historisé, état courant inchangé', async () => {
    seedOperation()
    await deliver(event({ state: 'livre', at: '2026-12-06T11:58:00' }))
    await deliver(event({ state: 'en_livraison', at: '2026-12-06T10:00:00' }))
    expect(h.db.t.parcels[0].rawStateName).toBe('livre')
    expect(h.db.t.parcelEvents).toHaveLength(2)
  })

  it('type d’événement non suivi ou JSON illisible (mais signé) → 200 ignoré', async () => {
    seedOperation()
    expect((await deliver(event({ type: 'parcel.created' }))).outcome).toBe('ignored')
    expect((await deliver('pas du json')).outcome).toBe('ignored')
    expect(h.db.t.webhookEvents).toHaveLength(0)
  })

  it('le corps n’est jamais journalisé', async () => {
    seedOperation()
    await deliver(event())
    await deliver(event({ parcelId: 'inconnu' }))
    await deliver(event(), { secret: 'whsec_' + Buffer.from('x'.repeat(24)).toString('base64') })
    const logged = allLogged()
    expect(logged).not.toContain('Client Réel')
    expect(logged).not.toContain('+213555123456')
    expect(logged).not.toContain(FAKE_WEBHOOK_SECRET)
  })
})
