// Connexion avec retour vers la page demandée. Deux retours seulement sont
// acceptés, chacun par son validateur strict :
// - une demande d'autorisation partenaire (design §8, « Connexion ») :
//   /connect/authorize?request=fmr_… ;
// - une page du tableau de bord : chemin /dashboard/… revalidé.
// Sinon la destination reste choisie par le rôle.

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

import { safeConnectCallback } from '@/lib/partners/callback'
import { loginAction } from '@/app/auth/login/actions'

const REQUEST = 'fmr_abcdefghijklmnopqrstuvwxyz012345'
const SAFE = `/connect/authorize?request=${REQUEST}`

function form(fields: Record<string, string>) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

describe('safeConnectCallback', () => {
  it('accepte un retour vers /connect/authorize avec une demande', () => {
    expect(safeConnectCallback(SAFE)).toBe(SAFE)
    expect(safeConnectCallback('/connect/authorize?request=fmr_ABC-def_0123456789abcdef')).toBe(
      '/connect/authorize?request=fmr_ABC-def_0123456789abcdef',
    )
  })

  it.each([
    ['null', null],
    ['vide', ''],
    ['URL absolue', 'https://evil.dz'],
    ['URL absolue vers authorize', `https://evil.dz${SAFE}`],
    ['URL protocole-relative', '//evil.dz'],
    ['protocole-relative vers authorize', `//evil.dz${SAFE}`],
    ['autre chemin', '/dashboard'],
    ['traversée', '/connect/authorize/../x'],
    ['traversée encodée', `/connect/authorize/%2e%2e/x?request=${REQUEST}`],
    ['paramètre en plus', `${SAFE}&next=https://evil.dz`],
    ['fragment', `${SAFE}#x`],
    ['demande trop courte', '/connect/authorize?request=fmr_x'],
    ['préfixe absent', `/connect/authorize?request=${REQUEST.slice(4)}`],
    ['barre oblique inverse', `/\\evil.dz${SAFE}`],
    ['espace en tête', ` ${SAFE}`],
    ['saut de ligne final', `${SAFE}\n`],
  ])('refuse %s', (_label, raw) => {
    expect(safeConnectCallback(raw)).toBeNull()
  })
})

describe('loginAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSignIn.mockResolvedValue(undefined)
    mockUserFindUnique.mockResolvedValue({ role: 'VENDOR' })
  })

  it('renvoie le retour partenaire sûr s’il est fourni', async () => {
    const res = await loginAction(form({ email: 'v@example.com', password: 'secret123', callbackUrl: SAFE }))
    expect(res).toEqual({ redirectTo: SAFE })
  })

  it('renvoie vers la page du tableau de bord demandée', async () => {
    const res = await loginAction(
      form({ email: 'v@example.com', password: 'secret123', callbackUrl: '/dashboard/claims/abc123' }),
    )
    expect(res).toEqual({ redirectTo: '/dashboard/claims/abc123' })
  })

  it('ignore un retour non sûr et garde la destination du rôle', async () => {
    const res = await loginAction(
      form({ email: 'v@example.com', password: 'secret123', callbackUrl: 'https://evil.dz' }),
    )
    expect(res).toEqual({ redirectTo: '/dashboard' })
  })

  it.each([
    'https://evil.dz',
    '//evil.dz/dashboard',
    '/admin',
    '/dashboard/../admin',
    `https://evil.dz${SAFE}`,
    `//evil.dz${SAFE}`,
    `${SAFE}&next=https://evil.dz`,
    `/dashboard?next=${SAFE}`,
  ])('ignore le retour non sûr %s et garde la destination du rôle', async (callbackUrl) => {
    const res = await loginAction(form({ email: 'v@example.com', password: 'secret123', callbackUrl }))
    expect(res).toEqual({ redirectTo: '/dashboard' })
  })

  it('choisit la destination par le rôle sans retour (inchangé)', async () => {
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

  it('ne renvoie pas le retour partenaire si la connexion échoue', async () => {
    const { CredentialsSignin } = await import('@auth/core/errors')
    mockSignIn.mockRejectedValue(new CredentialsSignin())
    const res = await loginAction(form({ email: 'v@example.com', password: 'faux', callbackUrl: SAFE }))
    expect(res).toEqual({ error: 'Email ou mot de passe incorrect' })
  })

  it('ne renvoie pas le retour du tableau de bord si la connexion échoue', async () => {
    const { CredentialsSignin } = await import('@auth/core/errors')
    mockSignIn.mockRejectedValue(new CredentialsSignin())
    const res = await loginAction(
      form({ email: 'v@example.com', password: 'faux', callbackUrl: '/dashboard/claims' }),
    )
    expect(res).toEqual({ error: 'Email ou mot de passe incorrect' })
  })
})
