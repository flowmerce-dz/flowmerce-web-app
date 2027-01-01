// Page « Clients signalés » sur base PostgreSQL RÉELLE et TEMPORAIRE : les vraies
// actions, la vraie lecture et le vrai quota, avec la session de chaque boutique.
//
// Mêmes règles que partners.db.test.ts : ignoré sans
// PARTNERS_TEST_DATABASE_URL, et toute autre base que
// `flowmerce_partners_check` est refusée.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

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
  return { prisma: new PrismaClient({ adapter: new PrismaPg(new Pool({ connectionString: url, max: 20 })) }) }
})
const m = vi.hoisted(() => ({
  userId: '',
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/logger', () => ({ log: m.log }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: async () => ({ user: { id: m.userId, role: 'VENDOR' } }) }))
vi.mock('@/lib/partners/session', () => ({ assertPartnerSessionActive: async () => {} }))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { prisma } from '@/lib/prisma'
import { hashApiKey } from '@/lib/utils'
import { TERMS_VERSION } from '@/lib/terms'
import { computeFraudScore, readCustomerActivity } from '@/lib/fraud-score'
import { listVendorRefusals, parseRefusalQuery } from '@/lib/services/refusal-list'
import { cancelRefusalAction, reportRefusalAction } from '@/app/dashboard/refusals/actions'
import { POST as postRefusal } from '@/app/api/fraud/report-refusal/route'

const RUN = `essai-page-refus-${Date.now().toString(36)}`
const A = { id: '', userId: '', key: `flw_${RUN}_a` }
const B = { id: '', userId: '', key: `flw_${RUN}_b` }
/** Boutique dont le quota est épuisé par l'essai du quota. */
const C = { id: '', userId: '', key: `flw_${RUN}_c` }
type Shop = typeof A

const base = 10_000_000 + (Date.now() % 80_000_000)
let seq = 0
/** Numéro national neuf, sans le 0. */
const fresh = () => `5${base + seq++}`

const as = (shop: Shop) => { m.userId = shop.userId }
function report(shop: Shop, orderId: string, phone: string, over: Record<string, string> = {}) {
  as(shop)
  const form = new FormData()
  const values = { orderId, phone, reason: 'ORDER_DENIED', sharing: 'non', parcel: 'oui', otherParcel: 'oui', ...over }
  for (const [name, value] of Object.entries(values)) form.set(name, value)
  return reportRefusalAction(form)
}
const list = (shop: Shop, q?: string, page = '1') => listVendorRefusals(shop.id, parseRefusalQuery({ q, page }), 20)
const orders = async (shop: Shop, q?: string) => (await list(shop, q)).refusals.map((r) => r.orderId)
const stored = (shop: Shop, orderId: string) =>
  prisma.refusalReport.findUnique({ where: { vendorId_orderId: { vendorId: shop.id, orderId } } })
const score = async (shop: Shop, phone: string) => computeFraudScore(await readCustomerActivity({ phone }, shop.id))
const viaApi = (shop: Shop, orderId: string, phone: string) => postRefusal(new NextRequest('https://app.test/api/fraud/report-refusal', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': shop.key },
  body: JSON.stringify({ order_id: orderId, customer_phone: phone }),
}))

describe.skipIf(!DB_URL)('page « Clients signalés » sur PostgreSQL', () => {
  beforeAll(async () => {
    for (const shop of [A, B, C]) {
      const user = await prisma.user.create({
        data: {
          email: `${shop.key}@shop.test`, name: 'Vendeur', role: 'VENDOR',
          vendor: { create: {
            companyName: 'Boutique', phone: '0555000000', status: 'APPROVED',
            apiKeys: { create: { name: 'essai', key: hashApiKey(shop.key) } },
            termsAcceptances: { create: { version: TERMS_VERSION } },
          } },
        },
        include: { vendor: true },
      })
      shop.id = user.vendor!.id
      shop.userId = user.id
    }
  })
  afterAll(async () => {
    const vendorId = { in: [A.id, B.id, C.id] }
    await prisma.refusalReport.deleteMany({ where: { vendorId } })
    await prisma.returnRateLimit.deleteMany({ where: { key: { in: [A, B, C].map((s) => `refusal:${s.id}`) } } })
    await prisma.user.deleteMany({ where: { email: { startsWith: `flw_${RUN}` } } })
    await prisma.$disconnect()
  })

  it('un marchand ne voit pas et n’annule pas le signalement d’un autre', async () => {
    const phone = `0${fresh()}`
    expect(await report(A, 'ISO-1', phone, { sharing: 'oui' })).toEqual({ ok: true })

    // Partagé, même numéro, même commande : toujours invisible chez B.
    expect(await orders(B)).not.toContain('ISO-1')
    expect(await orders(B, phone)).toEqual([])
    expect(await orders(B, 'ISO-1')).toEqual([])

    as(B)
    await cancelRefusalAction('ISO-1')
    expect(await stored(A, 'ISO-1')).not.toBeNull()

    // Les deux ont la même commande : chacun n'annule que la sienne.
    expect(await report(B, 'ISO-1', phone)).toEqual({ ok: true })
    await cancelRefusalAction('ISO-1')
    expect(await stored(B, 'ISO-1')).toBeNull()
    expect(await stored(A, 'ISO-1')).not.toBeNull()
  })

  it('annulation falsifiée avec un filtre : rien n’est supprimé', async () => {
    await report(A, 'FAUX-1', `0${fresh()}`)
    as(A)
    for (const forged of [{ contains: '' }, { not: '' }, { in: ['FAUX-1'] }]) {
      expect((await cancelRefusalAction(forged as unknown as string)).ok).toBe(false)
    }
    expect(await stored(A, 'FAUX-1')).not.toBeNull()
  })

  it('toutes les écritures d’un numéro trouvent exactement les mêmes lignes', async () => {
    const national = fresh()
    const formats = [
      `0${national}`, `+213${national}`, `213${national}`, `00213${national}`, `+213 (0)${national}`,
      `0${national.slice(0, 3)} ${national.slice(3, 5)} ${national.slice(5)}`, `0${national.slice(0, 3)}-${national.slice(3)}`,
    ]
    for (const [i, phone] of formats.entries()) expect(await report(A, `TEL-${i}`, phone)).toEqual({ ok: true })
    // Une commande dont le numéro contient ce téléphone : trouvée par tous, ou par aucun.
    await report(A, `0${national}`, `0${fresh()}`)

    const expected = await orders(A, formats[0])
    expect(expected).toHaveLength(formats.length + 1)
    for (const q of formats) expect(await orders(A, q), q).toEqual(expected)
    expect(await orders(A, `0${fresh()}`)).toEqual([])
  })

  it('recherche par numéro de commande : casse et ponctuation, sans caractère joker', async () => {
    await report(A, 'WC-Abc-12_7', `0${fresh()}`)
    await report(A, '#2026-12-000123', `0${fresh()}`)
    expect(await orders(A, 'wc-abc')).toEqual(['WC-Abc-12_7'])
    expect(await orders(A, '2026-12-000123')).toEqual(['#2026-12-000123'])
    expect(await orders(A, '#2026')).toEqual(['#2026-12-000123'])
    expect(await orders(A, 'wc%')).toEqual([])
    expect(await orders(A, "'; DROP TABLE x --")).toEqual([])
    expect(await orders(A, 'wc-abc\0')).toEqual(['WC-Abc-12_7'])
  })

  it('du plus récent au plus ancien, par pages ; e-mail à défaut de téléphone ; rien d’autre n’est lu', async () => {
    const day = (n: number) => new Date(Date.UTC(2020, 0, 1 + n))
    await prisma.refusalReport.createMany({ data: Array.from({ length: 25 }, (_, i) => ({
      vendorId: B.id, orderId: `PAGE-${i}`, customerEmail: `${RUN}-${i}@example.test`,
      customerPhone: i % 2 ? `0${fresh()}` : null, sharingConsent: true, reasonCode: 'LATE' as const, createdAt: day(i),
    })) })

    const first = await list(B, 'PAGE-')
    expect(first).toMatchObject({ total: 25, page: 1 })
    expect(first.refusals.map((r) => r.orderId)).toEqual(Array.from({ length: 20 }, (_, i) => `PAGE-${24 - i}`))
    const last = await list(B, 'PAGE-', '99')
    expect(last.page).toBe(2)
    expect(last.refusals.map((r) => r.orderId)).toEqual(['PAGE-4', 'PAGE-3', 'PAGE-2', 'PAGE-1', 'PAGE-0'])

    expect(last.refusals[0].contact).toBe(`${RUN}-4@example.test`)
    expect(last.refusals[1].contact).toMatch(/^05/)
    expect(Object.keys(first.refusals[0]).sort()).toEqual(['contact', 'createdAt', 'orderId', 'reasonCode'])
    expect(first.refusals[0].createdAt).toEqual(day(24))
  })

  it('réponse Non : rien chez les autres ; réponse Oui : partagé', async () => {
    const phone = `0${fresh()}`
    await report(A, 'PART-NON', phone, { sharing: 'non' })
    expect(await stored(A, 'PART-NON')).toMatchObject({ sharingConsent: false })
    expect(await score(A, phone)).toBe(10)
    expect(await score(B, phone)).toBe(0)

    await report(A, 'PART-OUI', phone, { sharing: 'oui' })
    expect(await stored(A, 'PART-OUI')).toMatchObject({ sharingConsent: true })
    expect(await score(B, phone)).toBe(10)
  })

  it('commande déjà signalée : rien ne change ; annuler puis signaler à nouveau corrige', async () => {
    const phone = `0${fresh()}`
    await report(A, 'DEJA-1', phone)
    const before = await stored(A, 'DEJA-1')

    const again = await report(A, 'DEJA-1', `0${fresh()}`, { reason: 'LATE', sharing: 'oui' })
    expect(again).toEqual({ ok: false, message: expect.stringContaining('déjà signalée') })
    expect(await stored(A, 'DEJA-1')).toEqual(before)

    expect(await cancelRefusalAction('DEJA-1')).toEqual({ ok: true })
    expect(await stored(A, 'DEJA-1')).toBeNull()
    expect(await report(A, 'DEJA-1', phone, { reason: 'LATE', sharing: 'oui' })).toEqual({ ok: true })
    expect(await stored(A, 'DEJA-1')).toMatchObject({ reasonCode: 'LATE', sharingConsent: true })
  })

  it('même téléphone, autre commande : la question est posée, puis la réponse suivie', async () => {
    const national = fresh()
    const ask = { otherParcel: '' }
    const day = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000)
    const past = (shop: Shop, orderId: string, customerPhone: string, createdAt: Date) =>
      prisma.refusalReport.create({ data: { vendorId: shop.id, orderId, customerPhone, createdAt } })

    // Une autre boutique, ou un signalement de plus de 30 jours : aucune question.
    await past(B, 'COLIS-B', `0${national}`, day(1))
    await past(A, 'COLIS-VIEUX', `0${national}`, day(30.01))
    expect(await report(A, 'COLIS-1', `0${national}`, ask)).toEqual({ ok: true })
    await past(A, 'COLIS-RECENT', `+213 ${national}`, day(29.99))

    for (const phone of [`0${national}`, `+213${national}`, `00213${national}`, `213 ${national.slice(0, 3)} ${national.slice(3)}`]) {
      const asked = await report(A, 'COLIS-2', phone, ask)
      expect(asked).toEqual({ ok: false, recent: [
        { orderId: 'COLIS-1', date: expect.stringMatching(/^\d\d\/\d\d\/\d{4}$/) },
        { orderId: 'COLIS-RECENT', date: expect.any(String) },
      ] })
    }
    expect(await stored(A, 'COLIS-2')).toBeNull()

    expect(await report(A, 'COLIS-2', `0${national}`)).toEqual({ ok: true })
    expect(await stored(A, 'COLIS-2')).not.toBeNull()

    // Signalé par l'application de la boutique sous un autre numéro : vu aussi.
    const other = `0${fresh()}`
    expect((await viaApi(A, 'WC-ABCD-12-0', other)).status).toBe(200)
    expect(await report(A, '12', other, ask)).toMatchObject({ ok: false, recent: [{ orderId: 'WC-ABCD-12-0' }] })
    // L'API, elle, ne pose aucune question.
    expect((await viaApi(A, 'WC-ABCD-13-0', other)).status).toBe(200)
  })

  it('deux envois simultanés de la même commande : un seul enregistré, l’autre est prévenu', async () => {
    const phone = `0${fresh()}`
    const results = await Promise.all([report(A, 'DOUBLE-1', phone), report(A, 'DOUBLE-1', phone)])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.find((r) => !r.ok)).toMatchObject({ message: expect.stringContaining('déjà signalée') })
  })

  it('quota : 30 par 24 h, commun à la page et à la clé du marchand', async () => {
    for (let i = 0; i < 15; i++) expect(await report(C, `Q-${i}`, `0${fresh()}`)).toEqual({ ok: true })
    for (let i = 15; i < 30; i++) expect((await viaApi(C, `Q-${i}`, `0${fresh()}`)).status).toBe(200)

    expect(await report(C, 'Q-30', `0${fresh()}`)).toEqual({ ok: false, message: expect.stringContaining('limite de signalements') })
    expect((await viaApi(C, 'Q-30', `0${fresh()}`)).status).toBe(429)
    expect(await stored(C, 'Q-30')).toBeNull()

    // Annuler ne rend pas de place, et reste possible.
    expect(await cancelRefusalAction('Q-0')).toEqual({ ok: true })
    expect((await report(C, 'Q-0', `0${fresh()}`)).ok).toBe(false)
  })

  it('aucun téléphone ni e-mail dans les logs', () => {
    const logged = JSON.stringify(Object.values(m.log).flatMap((fn) => fn.mock.calls))
    expect(logged).toContain('report-refusal.cancelled')
    expect(logged).not.toContain('@example.test')
    expect(logged).not.toContain(String(base).slice(0, 5))
  })
})
