// Refus à la livraison sur base PostgreSQL RÉELLE et TEMPORAIRE : partage, durée,
// annulation, formats de téléphone, suppression, par les vraies routes.
//
// Mêmes règles que partners.db.test.ts : ignoré sans
// PARTNERS_TEST_DATABASE_URL, et toute autre base que
// `flowmerce_partners_check` est refusée.

import { describe, it, expect, vi, afterAll, beforeAll } from 'vitest'
import { NextRequest } from 'next/server'
import type { RefusalReason } from '@prisma/client'

const DB_URL = process.env.PARTNERS_TEST_DATABASE_URL

vi.mock('@/lib/prisma', async () => {
  const url = process.env.PARTNERS_TEST_DATABASE_URL
  if (!url) return { prisma: undefined }
  if (new URL(url).pathname !== '/flowmerce_partners_check') {
    throw new Error('PARTNERS_TEST_DATABASE_URL doit viser la base flowmerce_partners_check')
  }
  const { PrismaClient } = await import('@prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { Pool } = await import('pg')
  const pool = new Pool({ connectionString: url, max: 20 })
  return { prisma: new PrismaClient({ adapter: new PrismaPg(pool) }) }
})
const mockLog = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))
vi.mock('@/lib/env', () => ({ env: { NODE_ENV: 'test', ML_ENABLED: 'false' } }))
vi.mock('@/lib/services/ml', () => ({
  callMLPredict: async () => ({ ok: true, prediction: { resolution: { prediction: 'Exchange', confidence: 0.8, probabilities: {} } } }),
}))
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: async () => {}, notifyVendorNewClaim: async () => {} }))
vi.mock('@/lib/telegram/notify', () => ({ telegramNotifyVendorNewClaim: async () => {} }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))

import { prisma } from '@/lib/prisma'
import { hashApiKey } from '@/lib/utils'
import { cancelRefusal, computeFraudScore, readCustomerActivity, recordClaim, reportRefusal } from '@/lib/fraud-score'
import { ingestClaim } from '@/lib/services/claim-ingestion'
import { purgeExpiredRefusals } from '@/lib/services/refusal-purge'
import { GET as readRefusals, POST as postRefusal } from '@/app/api/fraud/report-refusal/route'
import { POST as postCancel } from '@/app/api/fraud/report-refusal/cancel/route'
import { POST as postPredict } from '@/app/api/predict/route'

const RUN = `essai-refus-${Date.now().toString(36)}`
const FORMATS = (national: string) => [
  `0${national}`, `+213${national}`, `213${national}`, `00213${national}`,
  `0${national.slice(0, 3)} ${national.slice(3, 5)} ${national.slice(5, 7)} ${national.slice(7)}`,
  `(+213) ${national.slice(0, 3)} ${national.slice(3)}`,
]
const phoneBase = 10_000_000 + (Date.now() % 80_000_000)
let seq = 0
/** Client neuf pour chaque essai : e-mail, et numéro national sans le 0. */
const fresh = () => {
  const n = seq++
  const national = `5${phoneBase + n}`
  return { email: `${RUN}-${n}@example.test`, national, phone: `0${national}` }
}

// Trois boutiques et leur clé API.
const A = { id: '', key: `flw_${RUN}_a` }
const B = { id: '', key: `flw_${RUN}_b` }
const C = { id: '', key: `flw_${RUN}_c` }
type Shop = typeof A

let order = 0
const report = (shop: Shop, contact: { email?: string; phone?: string }, reasonCode: RefusalReason = 'ORDER_DENIED', sharingConsent = false, orderId = `O${order++}`) =>
  reportRefusal({ vendorId: shop.id, customerEmail: contact.email, customerPhone: contact.phone, orderId, reasonCode, sharingConsent })
/** Refus enregistré à une date passée ou future, à midi heure d'Alger. */
const reported = (shop: Shop, contact: { email?: string; phone?: string }, day: string, reasonCode: RefusalReason, sharingConsent: boolean) =>
  prisma.refusalReport.create({ data: {
    vendorId: shop.id, orderId: `O${order++}`, customerEmail: contact.email ?? null, customerPhone: contact.phone ?? null,
    reasonCode, sharingConsent, createdAt: new Date(`${day}T12:00:00+01:00`),
  } })
const scoreFor = async (shop: Shop, contact: { email?: string; phone?: string }, day?: string) =>
  computeFraudScore(await readCustomerActivity(contact, shop.id, day ? new Date(`${day}T12:30:00+01:00`) : undefined))

const post = (path: string, shop: Shop, body: unknown) => new NextRequest(`https://app.test${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': shop.key }, body: JSON.stringify(body),
})
async function predict(shop: Shop, contact: { email?: string; phone?: string }) {
  const res = await postPredict(post('/api/predict', shop, {
    Customer_Gender: 'Female', Customer_Age: 30, Customer_Wilaya: 'Alger', Customer_Past_Returns: 0, Shop_Name: 'Boutique',
    Product_Category: 'Shoes', Product_Price_DA: 15000, Order_Quantity: 1, Total_Amount_DA: 15500, Payment_Method: 'CCP',
    Shipping_Method: 'Yalidine', Shipping_Cost_DA: 500, Return_Reason: 'Mauvaise taille', Days_to_Return: 5, Is_Suspicious: 0,
    Fraud_Score: 42, customer_email: contact.email, customer_phone: contact.phone,
  }))
  expect(res.status).toBe(200)
  return (await res.json()).fraud_score_applied as { value: number; source: string }
}
async function claim(shop: Shop, contact: { email: string; phone?: string }) {
  const result = await ingestClaim({
    vendor: { id: shop.id, companyName: 'Boutique' }, orderId: `O${order++}`, customerName: 'Client',
    customerEmail: contact.email, customerPhone: contact.phone ?? null, productName: `Produit ${order}`,
    description: 'Description', type: 'EXCHANGE', source: 'API', prediction: {},
  })
  if (!result.ok) throw new Error(result.code)
  return result.claim
}

describe.skipIf(!DB_URL)('refus de livraison sur PostgreSQL', () => {
  beforeAll(async () => {
    for (const shop of [A, B, C]) {
      const user = await prisma.user.create({
        data: {
          email: `${shop.key}@shop.test`, name: 'Vendeur', role: 'VENDOR',
          vendor: { create: {
            companyName: 'Boutique', phone: '0555000000', status: 'APPROVED',
            apiKeys: { create: { name: 'essai', key: hashApiKey(shop.key) } },
          } },
        },
        include: { vendor: true },
      })
      shop.id = user.vendor!.id
    }
  })
  afterAll(async () => {
    const vendorId = { in: [A.id, B.id, C.id] }
    await prisma.refusalReport.deleteMany({ where: { vendorId } })
    await prisma.predictionLog.deleteMany({ where: { vendorId } })
    await prisma.customerFraudRecord.deleteMany({ where: { customerEmail: { startsWith: RUN } } })
    await prisma.user.deleteMany({ where: { email: { startsWith: `flw_${RUN}` } } })
    await prisma.$disconnect()
  })

  it('UNREACHABLE : 0, puis 10, puis 20', async () => {
    const c = fresh()
    const results = []
    for (let i = 0; i < 3; i++) results.push(await report(A, c, 'UNREACHABLE'))
    expect(results.map((r) => r.newFraudScore)).toEqual([0, 10, 20])
    expect(results.map((r) => r.totalRefusals)).toEqual([0, 1, 2])
  })

  it.each([
    ['client inconnu ailleurs', false],
    ['client qui a déjà une réclamation', true],
  ])('refus non partagé avec e-mail et téléphone, %s : rien ne change chez une autre boutique', async (_label, known) => {
    const c = fresh()
    // Réclamation faite chez C avec le seul e-mail : le refus de A connaît aussi le téléphone.
    if (known) await claim(C, { email: c.email })
    const searches = [{ email: c.email }, ...FORMATS(c.national).map((phone) => ({ phone })), { email: c.email, phone: c.phone }]
    const seenByB = async () => Promise.all(searches.map(async (s) => ({
      activity: await readCustomerActivity(s, B.id), predict: await predict(B, s),
      later: await readCustomerActivity(s, B.id, new Date(Date.now() + 200 * 86_400_000)),
    })))

    const before = await seenByB()
    await report(A, c, 'REFUSED_NO_REASON')
    await report(A, c, 'ORDER_DENIED')
    expect(await seenByB()).toEqual(before)
    // Cherché par le téléphone, le client reste inconnu de B : le refus ne relie pas les deux contacts.
    expect(before[1].predict).toEqual({ value: 42, source: 'caller' })
    expect(await prisma.customerFraudRecord.count({ where: { customerEmail: c.email } })).toBe(known ? 1 : 0)

    // Chez A, il compte par l'un comme par l'autre.
    for (const s of searches) expect((await readCustomerActivity(s, A.id)).refusalPoints).toBe(20)
  })

  it('refus partagé chez A : compte chez B ; DAMAGED partagé : rien', async () => {
    const c = fresh()
    await claim(B, c)
    expect(await scoreFor(B, c)).toBe(5)

    await report(A, c, 'DAMAGED', true)
    expect(await readCustomerActivity(c, B.id)).toEqual({ totalClaims: 1, refusalPoints: 0, totalRefusals: 0, distinctVendors: 1 })

    await report(A, c, 'ORDER_DENIED', true)
    // 1 réclamation + 1 refus + 1 autre boutique
    expect(await scoreFor(B, c)).toBe(30)
    expect(await predict(B, { phone: c.phone })).toEqual({ value: 30, source: 'flowmerce_network' })
  })

  it('durée : refus partagé du 31/12/2026, puis relancé le 01/12/2027 par une autre boutique', async () => {
    const c = fresh()
    await reported(A, c, '2026-12-31', 'REFUSED_NO_REASON', true)
    expect(await scoreFor(B, c, '2027-12-30')).toBe(10)
    expect(await scoreFor(B, c, '2027-12-31')).toBe(0)

    await reported(C, c, '2027-12-01', 'REFUSED_NO_REASON', true)
    // 2 refus + 2 boutiques
    expect(await scoreFor(B, c, '2028-11-30')).toBe(35)
    expect(await scoreFor(B, c, '2028-12-01')).toBe(0)
  })

  it('un refus non partagé ne prolonge rien chez une autre boutique', async () => {
    const c = fresh()
    await reported(A, c, '2026-12-31', 'REFUSED_NO_REASON', true)
    await reported(A, c, '2027-12-01', 'REFUSED_NO_REASON', false)
    expect(await scoreFor(B, c, '2028-01-15')).toBe(0)
    expect(await scoreFor(A, c, '2028-01-15')).toBe(20)
  })

  it('annuler retire l’effet partout ; signaler à nouveau, autre motif et autre accord, compte une fois', async () => {
    const c = fresh()
    const send = (over: object) => postRefusal(post('/api/fraud/report-refusal', A, {
      order_id: `${RUN}-annule`, customer_email: c.email, customer_phone: c.phone, parcel_confirmed: true, ...over,
    }))
    expect(await (await send({ refusal_reason: 'ORDER_DENIED', sharing_consent: true })).json())
      .toMatchObject({ alreadyReported: false, newFraudScore: 10, totalRefusals: 1, distinctVendors: 1 })
    // Rejeu : ni motif, ni accord modifiés, rien de plus.
    expect(await (await send({ refusal_reason: 'DAMAGED' })).json()).toMatchObject({ alreadyReported: true, newFraudScore: 10 })
    expect(await scoreFor(B, c)).toBe(10)

    const cancel = () => postCancel(post('/api/fraud/report-refusal/cancel', A, { order_id: `${RUN}-annule` }))
    expect(await (await cancel()).json()).toEqual({ ok: true, cancelled: true })
    expect(await (await cancel()).json()).toEqual({ ok: true, cancelled: false })
    expect([await scoreFor(A, c), await scoreFor(B, c)]).toEqual([0, 0])

    expect(await (await send({ refusal_reason: 'REFUSED_NO_REASON' })).json()).toMatchObject({ alreadyReported: false, newFraudScore: 10, totalRefusals: 1 })
    expect([await scoreFor(A, c), await scoreFor(B, c)]).toEqual([10, 0])
  })

  it('ancien appel d’une application : 200, non précisé, non partagé, texte libre non enregistré', async () => {
    const c = fresh()
    const orderId = `${RUN}-ancien`
    const res = await postRefusal(post('/api/fraud/report-refusal', A, {
      order_id: orderId, customer_phone: c.phone, refusal_reason: 'Client absent ou injoignable', sharing_consent: true,
    }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, alreadyReported: false, newFraudScore: 0, distinctVendors: 0, totalRefusals: 0 })
    expect(await prisma.refusalReport.findFirstOrThrow({ where: { vendorId: A.id, orderId } }))
      .toMatchObject({ reasonCode: 'UNSPECIFIED', sharingConsent: false, reason: null })

    const list = await readRefusals(new NextRequest(`https://app.test/api/fraud/report-refusal?order_id=${orderId}`, { headers: { 'x-api-key': A.key } }))
    expect((await list.json()).reports).toMatchObject([{ orderId, refusalReason: null }])
  })

  it('ligne écrite par l’ancien code, sans les nouvelles colonnes : non précisée, non partagée', async () => {
    const id = `${RUN}-brut`
    await prisma.$executeRaw`INSERT INTO "RefusalReport" ("id", "vendorId", "orderId", "reason") VALUES (${id}, ${A.id}, ${id}, 'texte')`
    expect(await prisma.refusalReport.findUniqueOrThrow({ where: { id } })).toMatchObject({ reasonCode: 'UNSPECIFIED', sharingConsent: false })
  })

  it('toutes les écritures d’un numéro : même client, pour les refus et les réclamations', async () => {
    const c = fresh()
    const formats = FORMATS(c.national)
    for (const phone of formats) await report(A, { phone })
    for (const phone of formats) expect(await readCustomerActivity({ phone }, A.id)).toMatchObject({ totalRefusals: formats.length })

    for (const [i, phone] of formats.entries()) await claim(B, { email: `${RUN}-tel${i}@example.test`, phone })
    const records = await prisma.customerFraudRecord.findMany({ where: { customerEmail: { startsWith: `${RUN}-tel` } } })
    expect(records).toHaveLength(1)
    expect(records[0].totalClaims).toBe(formats.length)
    // Numéro gardé tel que reçu.
    expect((await prisma.claim.findMany({ where: { customerEmail: { startsWith: `${RUN}-tel` } } })).map((x) => x.customerPhone).sort()).toEqual([...formats].sort())
  })

  it('anciennes fiches en double : regroupées à la lecture, la plus ancienne reçoit les nouvelles réclamations', async () => {
    const c = fresh()
    const [first, second] = [`${RUN}-double1@example.test`, `${RUN}-double2@example.test`]
    const oldest = await prisma.customerFraudRecord.create({ data: { customerEmail: first, customerPhone: c.phone, totalClaims: 2, createdAt: new Date('2026-01-01') } })
    await prisma.customerFraudRecord.create({ data: { customerEmail: second, customerPhone: `+213${c.national}`, totalClaims: 1 } })

    for (const contact of [{ email: first }, { email: second }, { phone: `00213${c.national}` }]) {
      expect((await readCustomerActivity(contact, A.id)).totalClaims).toBe(3)
    }
    await claim(A, { email: second })
    expect((await prisma.customerFraudRecord.findUniqueOrThrow({ where: { id: oldest.id } })).totalClaims).toBe(3)
  })

  it('/api/predict et une réclamation : même score, pour chaque boutique', async () => {
    const c = fresh()
    await claim(C, c)
    await report(A, c, 'ORDER_DENIED', true)
    await report(A, c, 'UNREACHABLE')
    await report(A, c, 'UNREACHABLE', true)

    const scores = []
    for (const [i, shop] of [A, B].entries()) {
      const contact = { email: c.email, phone: FORMATS(c.national)[i + 1] }
      const { value } = await predict(shop, contact)
      const { id } = await claim(shop, contact)
      expect((await prisma.claim.findUniqueOrThrow({ where: { id } })).fraudScore).toBe(value)
      scores.push(value)
    }
    // A : 1 réclamation + 2 refus + 2 boutiques. B : 2 réclamations + 1 refus + 2 boutiques.
    expect(scores).toEqual([40, 35])
  })

  it('e-mail d’un client et téléphone d’un autre : les boutiques du second ne passent pas au premier', async () => {
    const victim = fresh()
    const other = fresh()
    await claim(A, { email: victim.email })
    await claim(B, { email: other.email, phone: other.phone })
    expect(await readCustomerActivity({ email: victim.email, phone: other.phone }, A.id)).toMatchObject({ totalClaims: 1, distinctVendors: 1 })
  })

  it('rejeu avec un autre contact : jamais le score de cet autre client', async () => {
    const c = fresh()
    const other = fresh()
    await report(B, other, 'ORDER_DENIED', true)
    await report(C, other, 'ORDER_DENIED', true)
    const orderId = `${RUN}-rejeu`
    await report(A, c, 'ORDER_DENIED', false, orderId)
    expect(await report(A, other, 'ORDER_DENIED', false, orderId)).toMatchObject({ alreadyReported: true, totalRefusals: 1, newFraudScore: 10 })
  })

  it('évènements simultanés : un seul refus par commande, un seul dossier par client', async () => {
    const c = fresh()
    const orderId = `${RUN}-simultane`
    const results = await Promise.all(Array.from({ length: 10 }, () => report(A, c, 'ORDER_DENIED', false, orderId)))
    expect(results.filter((r) => !r.alreadyReported)).toHaveLength(1)
    expect((await Promise.all(Array.from({ length: 10 }, () => cancelRefusal(A.id, orderId)))).filter(Boolean)).toHaveLength(1)

    await Promise.all(FORMATS(c.national).map((phone) => prisma.$transaction((tx) => recordClaim(tx, { email: c.email, phone }))))
    const records = await prisma.customerFraudRecord.findMany({ where: { customerEmail: c.email } })
    expect(records.map((r) => r.totalClaims)).toEqual([6])
  })

  describe('suppression des refus expirés', () => {
    const left = (ids: string[]) => prisma.refusalReport.findMany({ where: { id: { in: ids } }, select: { id: true } })
    const at = (day: string) => new Date(`${day}T03:00:00+01:00`)

    it('supprime ce qui ne compte plus pour personne, garde le reste, même relié par une autre écriture du numéro', async () => {
      const [gone, kept, linked] = [fresh(), fresh(), fresh()]
      const expired  = await reported(A, gone, '2020-01-01', 'ORDER_DENIED', true)
      const zero     = await reported(A, gone, '2020-01-02', 'DAMAGED', false)
      const old      = await reported(A, { phone: kept.phone }, '2020-01-01', 'ORDER_DENIED', true)
      const relaunch = await reported(B, { phone: `+213${kept.national}` }, '2020-12-01', 'UNREACHABLE', true)
      // Deux refus que seule une fiche client relie : l'un par e-mail, l'autre par téléphone.
      await prisma.customerFraudRecord.create({ data: { customerEmail: linked.email, customerPhone: linked.phone, totalClaims: 1 } })
      const byEmail  = await reported(A, { email: linked.email }, '2020-01-01', 'ORDER_DENIED', true)
      const byPhone  = await reported(B, { phone: linked.phone }, '2020-12-01', 'ORDER_DENIED', true)
      const before   = await scoreFor(C, { email: linked.email }, '2021-06-01')
      expect(before).toBe(40)   // 1 réclamation, 2 refus, 2 boutiques

      const all = [expired, zero, old, relaunch, byEmail, byPhone].map((r) => r.id)
      expect(await purgeExpiredRefusals(at('2021-06-01'))).toBe(2)
      expect((await left(all)).map((r) => r.id).sort()).toEqual([old, relaunch, byEmail, byPhone].map((r) => r.id).sort())
      expect(await scoreFor(C, { email: linked.email }, '2021-06-01')).toBe(before)

      expect(await purgeExpiredRefusals(at('2021-12-01'))).toBe(4)
      expect(await left(all)).toEqual([])
    })

    it('plus d’un lot', async () => {
      const c = fresh()
      await prisma.refusalReport.createMany({ data: Array.from({ length: 1100 }, (_, i) => ({
        vendorId: A.id, orderId: `${RUN}-lot-${i}`, customerEmail: i < 600 ? c.email : `${RUN}-lot${i}@example.test`,
        reasonCode: 'ORDER_DENIED' as const, createdAt: new Date('2019-01-01'),
      })) })
      expect(await purgeExpiredRefusals(at('2021-12-01'))).toBe(1100)
    })
  })

  it('aucun e-mail ni téléphone dans les logs', () => {
    const logged = JSON.stringify(Object.values(mockLog).flatMap((fn) => fn.mock.calls))
    expect(logged).not.toContain('@example.test')
    expect(logged).not.toMatch(/5\d{8}/)
  })
})
