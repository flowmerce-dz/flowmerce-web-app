// Connexion avec retour vers une page du tableau de bord : seul un chemin
// /dashboard/… revalidé est accepté ; sinon la destination reste choisie par
// le rôle.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSignIn, mockUserFindUnique } = vi.hoisted(() => ({
  mockSignIn: vi.fn(),
  mockUserFindUnique: vi.fn(),
}))

// next-auth importe next/server, introuvable sous vitest : seules ses erreurs servent ici.
vi.mock('next-auth', async () => {
  const errors = await import('@auth/core/errors')
  return { AuthError: errors.AuthError }
})
vi.mock('@/lib/auth', () => ({ signIn: (...args: unknown[]) => mockSignIn(...args) }))
vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) } },
}))

import { loginAction } from '@/app/auth/login/actions'

function form(fields: Record<string, string>) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

describe('loginAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSignIn.mockResolvedValue(undefined)
    mockUserFindUnique.mockResolvedValue({ role: 'VENDOR' })
  })

  it('renvoie vers la page du tableau de bord demandée', async () => {
    const res = await loginAction(
      form({ email: 'v@example.com', password: 'secret123', callbackUrl: '/dashboard/claims/abc123' }),
    )
    expect(res).toEqual({ redirectTo: '/dashboard/claims/abc123' })
  })

  it.each([
    'https://evil.dz',
    '//evil.dz/dashboard',
    '/admin',
    '/dashboard/../admin',
  ])('ignore le retour non sûr %s et garde la destination du rôle', async (callbackUrl) => {
    const res = await loginAction(form({ email: 'v@example.com', password: 'secret123', callbackUrl }))
    expect(res).toEqual({ redirectTo: '/dashboard' })
  })

  it('choisit la destination par le rôle sans retour', async () => {
    expect(await loginAction(form({ email: 'v@example.com', password: 'secret123' }))).toEqual({
      redirectTo: '/dashboard',
    })
    mockUserFindUnique.mockResolvedValue({ role: 'ADMIN' })
    expect(await loginAction(form({ email: 'a@example.com', password: 'secret123' }))).toEqual({
      redirectTo: '/admin',
    })
  })

  it('refuse un formulaire incomplet', async () => {
    const res = await loginAction(form({ email: 'v@example.com', callbackUrl: '/dashboard' }))
    expect(res).toEqual({ error: 'Email et mot de passe requis' })
    expect(mockSignIn).not.toHaveBeenCalled()
  })

  it('ne renvoie pas le retour si la connexion échoue', async () => {
    const { CredentialsSignin } = await import('@auth/core/errors')
    mockSignIn.mockRejectedValue(new CredentialsSignin())
    const res = await loginAction(
      form({ email: 'v@example.com', password: 'faux', callbackUrl: '/dashboard/claims' }),
    )
    expect(res).toEqual({ error: 'Email ou mot de passe incorrect' })
  })
})
