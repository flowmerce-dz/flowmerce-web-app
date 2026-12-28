import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { CredentialsSignin } from '@auth/core/errors'

const h = vi.hoisted(() => ({ signIn: vi.fn(), logError: vi.fn(), logWarn: vi.fn(), logInfo: vi.fn() }))

// next-auth ne se charge pas sous vitest (import « next/server » sans extension) ;
// il réexporte ses classes d'erreur depuis @auth/core/errors : mêmes classes.
vi.mock('next-auth', async () => {
  const errors = await import('@auth/core/errors')
  return { AuthError: errors.AuthError, CredentialsSignin: errors.CredentialsSignin }
})
vi.mock('@/lib/auth', () => ({ signIn: (...a: unknown[]) => h.signIn(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: h.logWarn, info: h.logInfo } }))

import { GET } from '@/app/connect/entree/route'

const TICKET = 'fmt_ticket-brut'
const call = (query: string) => GET(new NextRequest(`https://app.test/connect/entree${query}`))

function expectErrorRedirect(res: Response) {
  expect([302, 303, 307]).toContain(res.status)
  expect(new URL(res.headers.get('location')!).pathname).toBe('/connect/erreur')
  expect(res.headers.get('location')).not.toContain(TICKET)
  expect(res.headers.get('Cache-Control')).toBe('no-store')
  expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('GET /connect/entree', () => {
  it.each(['', '?ticket=', '?autre=1'])('ticket manquant (%s) → /connect/erreur sans signIn', async (q) => {
    expectErrorRedirect(await call(q))
    expect(h.signIn).not.toHaveBeenCalled()
  })

  it('ouvre la session via le fournisseur partner-ticket vers /dashboard', async () => {
    // Un signIn réussi lève la redirection de Next : elle doit remonter telle quelle.
    const redirect = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/dashboard;307;' })
    h.signIn.mockRejectedValue(redirect)
    await expect(call(`?ticket=${TICKET}`)).rejects.toBe(redirect)
    expect(h.signIn).toHaveBeenCalledWith('partner-ticket', { ticket: TICKET, redirectTo: '/dashboard' })
  })

  it('ticket refusé (AuthError) → /connect/erreur', async () => {
    h.signIn.mockRejectedValue(new CredentialsSignin())
    expectErrorRedirect(await call(`?ticket=${TICKET}`))
  })

  it('erreur autre qu’AuthError → relancée', async () => {
    const boom = new Error('inattendu')
    h.signIn.mockRejectedValue(boom)
    await expect(call(`?ticket=${TICKET}`)).rejects.toBe(boom)
  })

  it('ne journalise jamais le ticket', async () => {
    h.signIn.mockRejectedValue(new CredentialsSignin())
    await call(`?ticket=${TICKET}`)
    const all = JSON.stringify([h.logError.mock.calls, h.logWarn.mock.calls, h.logInfo.mock.calls])
    expect(all).not.toContain(TICKET)
  })
})
