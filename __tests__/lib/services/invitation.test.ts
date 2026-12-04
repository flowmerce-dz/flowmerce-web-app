// Cycle d'invitation : jeton valide, expiré, réutilisé, remplacé.
//
// `VerificationToken` et `User` sont simulés en mémoire pour suivre le jeton de
// sa création à sa consommation, avec la vraie logique de hachage.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcryptjs'

type TokenRow = { identifier: string; token: string; expires: Date }

const db = {
  tokens: [] as TokenRow[],
  users:  new Map<string, { id: string; email: string; password: string }>(),
}

function matches(row: TokenRow, where: Record<string, unknown>): boolean {
  if ('identifier' in where) {
    const id = where.identifier as string | { in: string[] }
    if (typeof id === 'string' ? row.identifier !== id : !id.in.includes(row.identifier)) return false
  }
  if ('token' in where && row.token !== where.token) return false
  if ('expires' in where && !(row.expires > (where.expires as { gt: Date }).gt)) return false
  return true
}

const mockPrisma = {
  $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  verificationToken: {
    create: vi.fn(async ({ data }: { data: TokenRow }) => { db.tokens.push({ ...data }); return data }),
    findUnique: vi.fn(async ({ where }: { where: { token: string } }) =>
      db.tokens.find((t) => t.token === where.token) ?? null),
    findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
      db.tokens.filter((t) => matches(t, where))),
    deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const before = db.tokens.length
      db.tokens = db.tokens.filter((t) => !matches(t, where))
      return { count: before - db.tokens.length }
    }),
  },
  user: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.users.get(where.id) ?? null),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: { password: string } }) => {
      const u = db.users.get(where.id)!
      u.password = data.password
      return u
    }),
  },
}

const mockSendEmail = vi.fn().mockResolvedValue(undefined)
const mockRedirect  = vi.fn((url: string) => { throw new Error(`NEXT_REDIRECT:${url}`) })

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.test' } }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: mockSendEmail,
}))
vi.mock('next/navigation', () => ({ redirect: mockRedirect }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const HOUR = 3600 * 1000
const NEW_PASSWORD = 'nouveau-mot-de-passe'

async function invite(now = new Date()) {
  const { createInvitation } = await import('@/lib/services/invitation')
  return mockPrisma.$transaction((tx) => createInvitation('user-1', tx as never, now)) as Promise<string>
}

function form(password: string, confirm = password) {
  const fd = new FormData()
  fd.set('password', password)
  fd.set('confirm', confirm)
  return fd
}

beforeEach(() => {
  vi.clearAllMocks()
  db.tokens = []
  db.users = new Map([['user-1', { id: 'user-1', email: 'amina@example.com', password: 'hash-inutilisable' }]])
})

describe('invitation', () => {
  it('stocke le jeton haché, avec une expiration à 48 h', async () => {
    const now   = new Date('2026-12-04T10:00:00Z')
    const token = await invite(now)

    expect(db.tokens).toHaveLength(1)
    expect(db.tokens[0].token).not.toBe(token)
    expect(db.tokens[0].token).toMatch(/^[0-9a-f]{64}$/)
    expect(db.tokens[0].expires).toEqual(new Date('2026-12-06T10:00:00Z'))
  })

  it('jeton valide : définit le mot de passe, invalide le jeton, redirige vers la connexion', async () => {
    const token = await invite()
    const { checkInvitation } = await import('@/lib/services/invitation')
    expect(await checkInvitation(token)).toEqual({ ok: true, userId: 'user-1' })

    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')
    await expect(acceptInvitationAction(token, {}, form(NEW_PASSWORD))).rejects.toThrow('NEXT_REDIRECT:/auth/login')

    const user = db.users.get('user-1')!
    expect(await bcrypt.compare(NEW_PASSWORD, user.password)).toBe(true)
    expect(db.tokens).toHaveLength(0)
  })

  it('jeton réutilisé : refusé, le mot de passe ne change plus', async () => {
    const token = await invite()
    const { acceptInvitation, getInvitationStatuses } = await import('@/lib/services/invitation')

    expect(await acceptInvitation(token, NEW_PASSWORD)).toMatchObject({ ok: true })
    const passwordAfterFirstUse = db.users.get('user-1')!.password

    expect(await acceptInvitation(token, 'autre-mot-de-passe')).toEqual({ ok: false, reason: 'INVALID' })
    expect(db.users.get('user-1')!.password).toBe(passwordAfterFirstUse)
    expect((await getInvitationStatuses(['user-1'])).get('user-1')).toBe('ACCEPTED')

    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')
    const state = await acceptInvitationAction(token, {}, form('autre-mot-de-passe'))
    expect(state).toEqual({ expired: true, error: 'Ce lien d’invitation n’est plus valide.' })
  })

  it('jeton expiré : refusé avec un message clair, l’admin voit l’invitation expirée', async () => {
    const token = await invite(new Date(Date.now() - 49 * HOUR))
    const { acceptInvitation, checkInvitation, getInvitationStatuses } = await import('@/lib/services/invitation')

    expect(await checkInvitation(token)).toEqual({ ok: false, reason: 'EXPIRED' })
    expect(await acceptInvitation(token, NEW_PASSWORD)).toEqual({ ok: false, reason: 'EXPIRED' })
    expect(db.users.get('user-1')!.password).toBe('hash-inutilisable')
    expect((await getInvitationStatuses(['user-1'])).get('user-1')).toBe('EXPIRED')

    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')
    const state = await acceptInvitationAction(token, {}, form(NEW_PASSWORD))
    expect(state).toEqual({ expired: true, error: 'Ce lien d’invitation a expiré.' })
  })

  it('renvoi : le nouveau jeton fonctionne, l’ancien est invalidé', async () => {
    const oldToken = await invite(new Date(Date.now() - 49 * HOUR))
    const { resendInvitation, acceptInvitation } = await import('@/lib/services/invitation')

    await resendInvitation({ id: 'user-1', email: 'amina@example.com', name: 'Amina' })

    expect(db.tokens).toHaveLength(1)
    const mail = mockSendEmail.mock.calls[0][0]
    const newToken = decodeURIComponent(mail.text.match(/\/invite\/(\S+)/)[1])

    expect(await acceptInvitation(oldToken, NEW_PASSWORD)).toEqual({ ok: false, reason: 'INVALID' })
    expect(await acceptInvitation(newToken, NEW_PASSWORD)).toEqual({ ok: true, userId: 'user-1' })
  })

  it('jeton inconnu : invalide', async () => {
    const { checkInvitation } = await import('@/lib/services/invitation')
    expect(await checkInvitation('inexistant')).toEqual({ ok: false, reason: 'INVALID' })
  })

  it('refuse des mots de passe différents ou trop courts sans consommer le jeton', async () => {
    const token = await invite()
    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')

    expect(await acceptInvitationAction(token, {}, form('court'))).toEqual({ error: '8 caractères minimum.' })
    expect(await acceptInvitationAction(token, {}, form(NEW_PASSWORD, 'different-123')))
      .toEqual({ error: 'Les deux mots de passe ne correspondent pas.' })
    expect(db.tokens).toHaveLength(1)
  })
})
