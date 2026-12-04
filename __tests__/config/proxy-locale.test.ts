// proxy.ts : l'admin reste en français sans toucher aux redirections
// d'authentification.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const h = vi.hoisted(() => ({ auth: vi.fn() }))
vi.mock('next-auth', () => ({ default: () => ({ auth: h.auth }) }))

import { proxy } from '@/proxy'
import { LOCALE_LOCK_HEADER } from '@/i18n/config'

const ev = {} as never
const lockedHeader = (res: Response) => res.headers.get(`x-middleware-request-${LOCALE_LOCK_HEADER}`)

describe('proxy — langue de l’admin', () => {
  beforeEach(() => h.auth.mockReset())

  it('admin autorisé : en-tête de verrouillage en français, cookies de session conservés', async () => {
    const authorized = NextResponse.next()
    authorized.headers.append('set-cookie', 'authjs.session-token=x; Path=/')
    h.auth.mockResolvedValue(new Response(null, authorized))

    const res = await proxy(new NextRequest('http://localhost/admin/vendors'), ev)
    expect(lockedHeader(res)).toBe('fr')
    expect(res.headers.getSetCookie()).toContain('authjs.session-token=x; Path=/')
  })

  it('admin non connecté : la redirection vers la connexion est rendue telle quelle', async () => {
    const redirect = NextResponse.redirect('http://localhost/auth/login?callbackUrl=%2Fadmin')
    h.auth.mockResolvedValue(redirect)

    const res = await proxy(new NextRequest('http://localhost/admin'), ev)
    expect(res).toBe(redirect)
    expect(lockedHeader(res)).toBeNull()
  })

  it('tableau de bord : aucune langue imposée', async () => {
    const authorized = new Response(null, NextResponse.next())
    h.auth.mockResolvedValue(authorized)

    const res = await proxy(new NextRequest('http://localhost/dashboard'), ev)
    expect(res).toBe(authorized)
    expect(lockedHeader(res)).toBeNull()
  })
})
