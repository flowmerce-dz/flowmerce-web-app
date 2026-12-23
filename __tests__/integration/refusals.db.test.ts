// Signalement et annulation d'un refus sur base PostgreSQL RÉELLE et TEMPORAIRE :
// le compteur du client suit les signalements, même simultanés.
//
// Mêmes règles que partners.db.test.ts : ignoré sans
// PARTNERS_TEST_DATABASE_URL, et toute autre base que
// `flowmerce_partners_check` est refusée.

import { describe, it, expect, vi, afterAll } from 'vitest'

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

import { prisma } from '@/lib/prisma'
import { cancelRefusal, reportRefusal } from '@/lib/fraud-score'

const RUN = `essai-refus-${Date.now().toString(36)}`
let seq = 0
/** Client et vendeurs neufs pour chaque essai. */
const fresh = () => {
  const n = seq++
  return { email: `${RUN}-${n}@example.test`, phone: `${RUN}-${n}`, a: `${RUN}-a${n}`, b: `${RUN}-b${n}` }
}
const records = (email: string) => prisma.customerFraudRecord.findMany({ where: { customerEmail: email } })
const recordOf = async (email: string) => {
  const rows = await records(email)
  expect(rows).toHaveLength(1)
  return rows[0]
}

describe.skipIf(!DB_URL)('refus de livraison sur PostgreSQL', () => {
  afterAll(async () => {
    await prisma.refusalReport.deleteMany({ where: { vendorId: { startsWith: RUN } } })
    await prisma.customerFraudRecord.deleteMany({ where: { OR: [{ customerEmail: { startsWith: RUN } }, { customerPhone: { startsWith: RUN } }] } })
    await prisma.$disconnect()
  })

  it('deux vendeurs signalent, un annule : compteur, vendeurs et date suivent', async () => {
    const c = fresh()
    await reportRefusal({ vendorId: c.a, customerEmail: c.email, orderId: '1' })
    const second = await reportRefusal({ vendorId: c.b, customerEmail: c.email, orderId: '1' })

    // 2 refus × 10 + 1 autre vendeur × 15
    expect(second).toMatchObject({ alreadyReported: false, totalRefusals: 2, distinctVendors: 2, newFraudScore: 35 })

    expect(await cancelRefusal(c.b, '1')).toBe(true)
    const record = await recordOf(c.email)
    const left = await prisma.refusalReport.findFirstOrThrow({ where: { vendorId: c.a } })
    expect(record).toMatchObject({ totalRefusals: 1, distinctVendors: 1, lastRefusalAt: left.createdAt })

    // Le signalement de l'autre vendeur n'est pas à lui.
    expect(await cancelRefusal(c.b, '1')).toBe(false)
    expect(await cancelRefusal(c.a, '1')).toBe(true)
    expect(await recordOf(c.email)).toMatchObject({ totalRefusals: 0, distinctVendors: 0, lastRefusalAt: null })
  })

  it('10 signalements simultanés de la même commande : un seul compté', async () => {
    const c = fresh()
    await prisma.customerFraudRecord.create({ data: { customerEmail: c.email } })
    const results = await Promise.all(Array.from({ length: 10 }, () => reportRefusal({ vendorId: c.a, customerEmail: c.email, orderId: '1' })))

    expect(results.filter((r) => !r.alreadyReported)).toHaveLength(1)
    expect((await recordOf(c.email)).totalRefusals).toBe(1)
  })

  it('10 annulations simultanées : un seul décompte', async () => {
    const c = fresh()
    await reportRefusal({ vendorId: c.a, customerEmail: c.email, orderId: '1' })
    await reportRefusal({ vendorId: c.a, customerEmail: c.email, orderId: '2' })
    const results = await Promise.all(Array.from({ length: 10 }, () => cancelRefusal(c.a, '1')))

    expect(results.filter(Boolean)).toHaveLength(1)
    expect((await recordOf(c.email)).totalRefusals).toBe(1)
  })

  it('le dossier décompté est celui où le refus a été compté', async () => {
    const c = fresh()
    // Compté sur le dossier trouvé par téléphone ; un dossier à cet e-mail naît ensuite.
    const byPhone = await prisma.customerFraudRecord.create({ data: { customerPhone: c.phone } })
    await reportRefusal({ vendorId: c.a, customerEmail: c.email, customerPhone: c.phone, orderId: '1' })
    const byEmail = await prisma.customerFraudRecord.create({ data: { customerEmail: c.email, totalRefusals: 3 } })

    expect(await cancelRefusal(c.a, '1')).toBe(true)
    expect(await prisma.customerFraudRecord.findUniqueOrThrow({ where: { id: byPhone.id } })).toMatchObject({ totalRefusals: 0 })
    expect(await prisma.customerFraudRecord.findUniqueOrThrow({ where: { id: byEmail.id } })).toMatchObject({ totalRefusals: 3 })
  })

  it('ancien signalement, sans dossier noté : retrouvé par son client, jamais sous zéro', async () => {
    const c = fresh()
    await prisma.customerFraudRecord.create({ data: { customerEmail: c.email, totalRefusals: 0 } })
    await prisma.refusalReport.create({ data: { vendorId: c.a, customerEmail: c.email, orderId: '1' } })

    expect(await cancelRefusal(c.a, '1')).toBe(true)
    expect((await recordOf(c.email)).totalRefusals).toBe(0)
  })

  it('rejeu avec un autre contact : ni dossier créé, ni score de cet autre client', async () => {
    const c = fresh()
    const other = fresh()
    await prisma.customerFraudRecord.create({ data: { customerEmail: other.email, totalRefusals: 4, distinctVendors: 3 } })
    await reportRefusal({ vendorId: c.a, customerEmail: c.email, orderId: '1' })
    const replay = await reportRefusal({ vendorId: c.a, customerEmail: other.email, orderId: '1' })
    await reportRefusal({ vendorId: c.a, customerEmail: `${RUN}-inconnu@example.test`, orderId: '1' })

    expect(replay).toMatchObject({ alreadyReported: true, totalRefusals: 1, newFraudScore: 10 })
    expect(await records(`${RUN}-inconnu@example.test`)).toHaveLength(0)
  })
})
