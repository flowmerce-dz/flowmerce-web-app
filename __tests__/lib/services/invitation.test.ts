// Cycle d'invitation : jeton valide, expiré, réutilisé, remplacé.
//
// `VerificationToken` et `User` sont simulés en mémoire pour suivre le jeton de
// sa création à sa consommation, avec la vraie logique de hachage.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcryptjs'

type TokenRow = { identifier: string; token: string; expires: Date }

type VendorRow = { id: string; userId: string; vendorCategories: string[] }

const db = {
  tokens:  [] as TokenRow[],
  users:   new Map<string, { id: string; email: string; password: string }>(),
  vendors: [] as VendorRow[],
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
  vendor: {
    update: vi.fn(async ({ where, data }: { where: { userId: string }; data: { vendorCategories: string[] } }) => {
      const v = db.vendors.find((row) => row.userId === where.userId)
      if (!v) throw new Error('Vendor introuvable')
      v.vendorCategories = data.vendorCategories
      return { id: v.id }
    }),
  },
  // Compte neuf : pas encore de politique de retour.
  returnPolicy: { findUnique: vi.fn(async () => null), update: vi.fn() },
  user: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      const u = db.users.get(where.id)
      if (!u) return null
      const v = db.vendors.find((row) => row.userId === u.id)
      return { ...u, vendor: v ? { vendorCategories: v.vendorCategories } : null }
    }),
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

const CATEGORIES = ['Clothing', 'Shoes'] as const

function form(password: string, confirm = password, categories: readonly string[] = CATEGORIES) {
  const fd = new FormData()
  fd.set('password', password)
  fd.set('confirm', confirm)
  for (const c of categories) fd.append('categories', c)
  return fd
}

beforeEach(() => {
  vi.clearAllMocks()
  db.tokens = []
  db.users = new Map([['user-1', { id: 'user-1', email: 'amina@example.com', password: 'hash-inutilisable' }]])
  db.vendors = [{ id: 'vendor-1', userId: 'user-1', vendorCategories: [] }]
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

  it('jeton valide : définit le mot de passe et les catégories, invalide le jeton, redirige vers la connexion', async () => {
    const token = await invite()
    const { checkInvitation } = await import('@/lib/services/invitation')
    expect(await checkInvitation(token)).toEqual({ ok: true, userId: 'user-1' })

    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')
    await expect(acceptInvitationAction(token, {}, form(NEW_PASSWORD))).rejects.toThrow('NEXT_REDIRECT:/auth/login')

    const user = db.users.get('user-1')!
    expect(await bcrypt.compare(NEW_PASSWORD, user.password)).toBe(true)
    expect(db.vendors[0].vendorCategories).toEqual(['Clothing', 'Shoes'])
    expect(db.tokens).toHaveLength(0)
  })

  it('jeton réutilisé : refusé, le mot de passe ne change plus', async () => {
    const token = await invite()
    const { acceptInvitation, getInvitationStatuses } = await import('@/lib/services/invitation')

    expect(await acceptInvitation(token, NEW_PASSWORD, ['Clothing'])).toMatchObject({ ok: true })
    const passwordAfterFirstUse = db.users.get('user-1')!.password

    expect(await acceptInvitation(token, 'autre-mot-de-passe', ['Books'])).toEqual({ ok: false, reason: 'INVALID' })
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
    expect(await acceptInvitation(token, NEW_PASSWORD, ['Clothing'])).toEqual({ ok: false, reason: 'EXPIRED' })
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

    expect(await acceptInvitation(oldToken, NEW_PASSWORD, ['Clothing'])).toEqual({ ok: false, reason: 'INVALID' })
    expect(await acceptInvitation(newToken, NEW_PASSWORD, ['Clothing'])).toEqual({ ok: true, userId: 'user-1' })
  })

  it('jeton inconnu : invalide', async () => {
    const { checkInvitation } = await import('@/lib/services/invitation')
    expect(await checkInvitation('inexistant')).toEqual({ ok: false, reason: 'INVALID' })
  })

  it('refuse des mots de passe différents ou trop courts sans consommer le jeton', async () => {
    const token = await invite()
    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')

    expect(await acceptInvitationAction(token, {}, form('court')))
      .toEqual({ fieldErrors: { password: '8 caractères minimum.' } })
    expect(await acceptInvitationAction(token, {}, form(NEW_PASSWORD, 'different-123')))
      .toEqual({ fieldErrors: { confirm: 'Les deux mots de passe ne correspondent pas.' } })
    expect(db.tokens).toHaveLength(1)
  })

  it('refuse l’activation sans catégorie, sans consommer le jeton ni toucher au compte', async () => {
    const token = await invite()
    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')

    const state = await acceptInvitationAction(token, {}, form(NEW_PASSWORD, NEW_PASSWORD, []))

    expect(state).toEqual({ fieldErrors: { categories: 'Choisissez au moins une catégorie.' } })
    expect(db.tokens).toHaveLength(1)
    expect(db.users.get('user-1')!.password).toBe('hash-inutilisable')
    expect(mockPrisma.vendor.update).not.toHaveBeenCalled()
  })

  it('refuse une catégorie inconnue, sans consommer le jeton', async () => {
    const token = await invite()
    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')

    const state = await acceptInvitationAction(token, {}, form(NEW_PASSWORD, NEW_PASSWORD, ['Clothing', 'Weapons']))

    expect(state).toEqual({ fieldErrors: { categories: 'Catégorie inconnue.' } })
    expect(db.tokens).toHaveLength(1)
    expect(db.vendors[0].vendorCategories).toEqual([])
  })

  it('retire les doublons avant d’enregistrer', async () => {
    const token = await invite()
    const { acceptInvitationAction } = await import('@/app/invite/[token]/actions')

    await expect(
      acceptInvitationAction(token, {}, form(NEW_PASSWORD, NEW_PASSWORD, ['Shoes', 'Shoes', 'Books'])),
    ).rejects.toThrow('NEXT_REDIRECT:/auth/login')
    expect(db.vendors[0].vendorCategories).toEqual(['Shoes', 'Books'])
  })

  it('échec de l’enregistrement des catégories : le jeton reste valable', async () => {
    const token = await invite()
    // Simule le rollback de la transaction : on travaille sur une copie.
    mockPrisma.$transaction.mockImplementationOnce(async (cb: (tx: unknown) => unknown) => {
      const snapshot = db.tokens.map((t) => ({ ...t }))
      try {
        return await cb(mockPrisma)
      } catch (err) {
        db.tokens = snapshot
        throw err
      }
    })
    db.vendors = []
    const { acceptInvitation } = await import('@/lib/services/invitation')

    await expect(acceptInvitation(token, NEW_PASSWORD, ['Clothing'])).rejects.toThrow()
    expect(db.tokens).toHaveLength(1)
  })
})

describe('page d’invitation', () => {
  type El = { type: unknown; props: Record<string, unknown> & { children?: unknown } }

  function findByType(node: unknown, type: unknown): El | null {
    if (!node || typeof node !== 'object') return null
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = findByType(child, type)
        if (hit) return hit
      }
      return null
    }
    const el = node as El
    if (el.type === type) return el
    return findByType(el.props?.children, type)
  }

  it('précoche les catégories déjà enregistrées, sans les valeurs hors liste', async () => {
    db.vendors[0].vendorCategories = ['Shoes', 'fashion', 'Beauty']
    const token = await invite()
    const { default: Page } = await import('@/app/invite/[token]/page')
    const { InviteForm } = await import('@/app/invite/[token]/InviteForm')

    const tree = await Page({ params: Promise.resolve({ token }) })
    const formEl = findByType(tree, InviteForm)

    expect(formEl).not.toBeNull()
    expect(formEl!.props.initialCategories).toEqual(['Shoes', 'Beauty'])
  })

  it('compte sans catégorie : rien n’est précoché', async () => {
    const token = await invite()
    const { default: Page } = await import('@/app/invite/[token]/page')
    const { InviteForm } = await import('@/app/invite/[token]/InviteForm')

    const formEl = findByType(await Page({ params: Promise.resolve({ token }) }), InviteForm)
    expect(formEl!.props.initialCategories).toEqual([])
  })
})
