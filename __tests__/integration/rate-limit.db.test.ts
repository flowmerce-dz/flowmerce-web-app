// Limiteur sur base PostgreSQL RÉELLE et TEMPORAIRE : compte juste sous
// concurrence, et heures en UTC quel que soit le fuseau de la connexion.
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
  // Fuseau loin de l'UTC : un décalage d'heure se verrait aussitôt.
  const pool = new Pool({ connectionString: url, max: 20, options: '-c timezone=Asia/Tokyo' })
  return { prisma: new PrismaClient({ adapter: new PrismaPg(pool) }) }
})

import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'

const HOUR = 60 * 60 * 1000
let seq = 0
const newKey = () => `essai-limiteur:${Date.now().toString(36)}:${seq++}`
const row = (key: string) => prisma.returnRateLimit.findUniqueOrThrow({ where: { key } })
const accepted = (results: boolean[]) => results.filter(Boolean).length

describe.skipIf(!DB_URL)('checkRateLimit sur PostgreSQL', () => {
  afterAll(async () => {
    await prisma.returnRateLimit.deleteMany({ where: { key: { startsWith: 'essai-limiteur:' } } })
    await prisma.$disconnect()
  })

  it('20 appels simultanés sous la limite → tous acceptés, tous comptés', async () => {
    const key = newKey()
    const results = await Promise.all(Array.from({ length: 20 }, () => checkRateLimit(key, 20, HOUR)))

    expect(accepted(results)).toBe(20)
    expect((await row(key)).count).toBe(20)
  })

  it('20 appels simultanés pour une limite de 5 → 5 acceptés exactement', async () => {
    const key = newKey()
    const results = await Promise.all(Array.from({ length: 20 }, () => checkRateLimit(key, 5, HOUR)))

    expect(accepted(results)).toBe(5)
    expect((await row(key)).count).toBe(5)
  })

  it('clés différentes au même instant → aucune ne gêne l’autre', async () => {
    const keys = Array.from({ length: 20 }, newKey)

    expect(accepted(await Promise.all(keys.map(key => checkRateLimit(key, 1, HOUR))))).toBe(20)
  })

  it('appel refusé : ni compté, ni fenêtre prolongée', async () => {
    const key = newKey()
    await checkRateLimit(key, 1, HOUR)
    const before = await row(key)

    expect(await checkRateLimit(key, 1, HOUR)).toBe(false)
    expect(await row(key)).toEqual(before)
  })

  it('fin de fenêtre écrite en UTC, relue juste par Prisma', async () => {
    const key = newKey()
    const start = Date.now()
    await checkRateLimit(key, 3, HOUR)
    const end = (await row(key)).resetAt.getTime()

    expect(end).toBeGreaterThanOrEqual(start + HOUR)
    expect(end).toBeLessThanOrEqual(Date.now() + HOUR)
  })

  it('fenêtre finie → compteur repart à 1 ; fenêtre en cours écrite par Prisma → respectée', async () => {
    const key = newKey()
    const full = await prisma.returnRateLimit.create({ data: { key, count: 3, resetAt: new Date(Date.now() + 5 * 60_000) } })

    expect(await checkRateLimit(key, 3, HOUR)).toBe(false)

    await prisma.returnRateLimit.update({ where: { key }, data: { resetAt: new Date(Date.now() - 1000) } })

    expect(accepted(await Promise.all(Array.from({ length: 10 }, () => checkRateLimit(key, 3, HOUR))))).toBe(3)
    expect(await row(key)).toMatchObject({ id: full.id, count: 3 })
  })
})
