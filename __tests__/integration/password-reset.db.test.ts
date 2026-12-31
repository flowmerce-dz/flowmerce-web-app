// Mot de passe oublié sur base PostgreSQL RÉELLE et TEMPORAIRE : demandes et
// changements simultanés, que les tests en mémoire ne prouvent pas.
//
// Mêmes règles que partners.db.test.ts : ignoré sans
// PARTNERS_TEST_DATABASE_URL, et toute autre base que
// `flowmerce_partners_check` est refusée. Aucun email n'est envoyé.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'

const DB_URL = process.env.PARTNERS_TEST_DATABASE_URL
const h = vi.hoisted(() => ({ sendEmail: vi.fn() }))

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
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: h.sendEmail,
}))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/partners/login-tickets', () => ({ consumeLoginTicket: vi.fn() }))

import type { JWT } from 'next-auth/jwt'
import { prisma } from '@/lib/prisma'
import { authorizePassword, jwtCallback } from '@/lib/auth-callbacks'
import { createInvitation } from '@/lib/services/invitation'
import { checkPasswordReset, requestPasswordReset, resetPassword } from '@/lib/services/password-reset'

const EMAIL = 'essai-mot-de-passe@example.test'
let userId = ''

/** `n` demandes dont le travail différé s'exécute au même moment. */
async function requests(n: number) {
  const tasks: Array<() => Promise<void>> = []
  for (let i = 0; i < n; i++) await requestPasswordReset(EMAIL, null, (t) => { tasks.push(t) })
  await Promise.all(tasks.map((t) => t()))
}
const links = () => h.sendEmail.mock.calls.map(([m]) => (m.text as string).match(/nouveau-mot-de-passe\/(\S+)/)?.[1] ?? '')
const cleanup = async () => {
  await prisma.verificationToken.deleteMany({ where: { identifier: { in: [`reset:${userId}`, `invite:${userId}`] } } })
  await prisma.user.deleteMany({ where: { email: EMAIL } })
  await prisma.returnRateLimit.deleteMany({ where: { key: { startsWith: 'password-reset:' } } })
}

describe.skipIf(!DB_URL)('mot de passe oublié sur PostgreSQL', () => {
  beforeEach(async () => {
    await cleanup()
    h.sendEmail.mockReset()
    userId = (await prisma.user.create({ data: { email: EMAIL, name: 'Essai', password: null } })).id
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  it('demandes simultanées : un seul jeton actif, un seul lien valable', async () => {
    await requests(3)
    expect(links()).toHaveLength(3)
    expect(await prisma.verificationToken.count({ where: { identifier: `reset:${userId}` } })).toBe(1)
    const valid = await Promise.all(links().map((t) => checkPasswordReset(t)))
    expect(valid.filter((c) => c.ok)).toHaveLength(1)
  })

  it('invitation en attente, demandes simultanées : une seule invitation, aucun lien de changement', async () => {
    await prisma.$transaction((tx) => createInvitation(userId, tx))
    await requests(3)
    const rows = await prisma.verificationToken.findMany({ where: { identifier: { endsWith: userId } } })
    expect(rows.map((r) => r.identifier)).toEqual([`invite:${userId}`])
  })

  it('quatrième demande dans l’heure : aucun envoi', async () => {
    await requests(4)
    expect(h.sendEmail).toHaveBeenCalledTimes(3)
  })

  it('même lien envoyé 5 fois au même instant : un seul changement', async () => {
    await requests(1)
    const passwords = Array.from({ length: 5 }, (_, i) => `mot-de-passe-${i}`)
    const results = await Promise.all(passwords.map((p) => resetPassword(links()[0], p)))
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    const winner = passwords[results.findIndex((r) => r.ok)]
    expect(await authorizePassword({ email: EMAIL, password: winner })).not.toBeNull()
  })

  it('la date relue en base vaut celle du jeton : session d’après valable, session d’avant fermée', async () => {
    await requests(1)
    expect(await resetPassword(links()[0], 'premier-mot-de-passe')).toMatchObject({ ok: true })
    const user = await authorizePassword({ email: EMAIL, password: 'premier-mot-de-passe' })
    const token = await jwtCallback({ token: { sub: userId } as JWT, user })
    expect(token!.passwordChangedAt).toEqual(expect.any(Number))
    expect(await jwtCallback({ token: token! })).toEqual(token)

    await requests(1)
    expect(await resetPassword(links()[1], 'second-mot-de-passe')).toMatchObject({ ok: true })
    expect(await jwtCallback({ token: token! })).toBeNull()
  })
})
