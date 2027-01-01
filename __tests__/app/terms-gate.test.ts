// Sans accord sur les conditions d'utilisation, chaque page, action et route du
// tableau de bord s'arrête côté serveur. Les listes sont comparées aux fichiers :
// une page, une action ou une route ajoutée sans contrôle fait échouer ce test.

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Session } from 'next-auth'

const h = vi.hoisted(() => ({
  role: 'VENDOR' as string,
  accepted: false,
  path: null as string | null,
  other: vi.fn(),
}))

// Seule lecture permise avant le refus : la boutique et son accord.
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get: (_t, model) => new Proxy({}, {
      get: (_m, method) => async (args: { select?: Record<string, unknown> }) => {
        if (model === 'vendor' && method === 'findUnique') {
          return { id: 'v1', status: 'APPROVED', rejectionReason: null, termsAcceptances: h.accepted ? [{ id: 't1' }] : [] }
        }
        h.other(`${String(model)}.${String(method)}`, args)
        throw new Error('lecture interdite')
      },
    }),
  }),
}))
const session = () => ({ user: { id: 'u1', role: h.role, email: 'v@shop.test', authMethod: 'password' }, expires: '2099-01-01' })
vi.mock('@/lib/getSession', () => ({ getSessionServer: async () => session(), getSessionFromRequest: async () => session() }))
vi.mock('@/lib/auth', () => ({ auth: async () => session() }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))
vi.mock('@/lib/storage', () => ({ uploadFile: vi.fn(), deleteFile: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(h.path ? { 'x-dashboard-path': h.path } : {}),
  cookies: async () => ({ get: () => undefined }),
}))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({}),
  redirect: (url: string) => {
    throw Object.assign(new Error(`REDIRECT:${url}`), { digest: `NEXT_REDIRECT;replace;${url};307;` })
  },
}))

import { authConfig } from '@/auth.config'
import { requireTermsAccepted, termsRequiredResponse } from '@/lib/terms-guard'

const ROOT = process.cwd()
const files = (dir: string, name: RegExp): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && name.test(e.name))
    .map((e) => relative(ROOT, join(e.parentPath, e.name)))
    .sort()
const source = (file: string) => readFileSync(join(ROOT, file), 'utf8')
const BLOCKED = 'REDIRECT:/conditions/accepter'

beforeEach(() => {
  h.role = 'VENDOR'
  h.accepted = false
  h.path = null
  h.other.mockClear()
})

describe('routes du tableau de bord', () => {
  // Réservées à l'administrateur, qui n'est pas concerné.
  const ADMIN_ONLY = ['app/api/vendors/[vendorId]', 'app/api/vendors/create-profile', 'app/api/vendors/documents/[documentId]', 'app/api/vendors/documents/view']
  const routes = files('app/api', /^route\.ts$/)
    .filter((f) => /getSession(Server|FromRequest)\(|await auth\(\)/.test(source(f)))
    .filter((f) => !f.startsWith('app/api/admin/') && !ADMIN_ONLY.some((p) => f.startsWith(`${p}/`)))

  it('toutes les routes de session d’un marchand sont couvertes', () => {
    expect(routes).toEqual([
      'app/api/api-keys/[keyId]/route.ts',
      'app/api/api-keys/route.ts',
      'app/api/claims/[claimId]/amend/route.ts',
      'app/api/claims/[claimId]/category/route.ts',
      'app/api/claims/[claimId]/route.ts',
      'app/api/claims/validation-mode/route.ts',
      'app/api/return-policy/route.ts',
      'app/api/vendors/documents/route.ts',
      'app/api/vendors/me/route.ts',
      'app/api/vendors/profile/route.ts',
    ])
  })

  it.each(routes)('%s : 403 terms_required, rien d’autre n’est lu', async (file) => {
    const handlers = await import(join(ROOT, file)) as Record<string, (r: NextRequest, c: unknown) => Promise<Response>>
    const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].filter((m) => m in handlers)
    expect(methods.length).toBeGreaterThan(0)
    for (const method of methods) {
      const res = await handlers[method](
        new NextRequest('https://app.test/api', { method, body: method === 'GET' ? undefined : '{}' }),
        { params: Promise.resolve({ claimId: 'c1', keyId: 'k1' }) },
      )
      expect([method, res.status, (await res.json()).code]).toEqual([method, 403, 'terms_required'])
    }
    expect(h.other).not.toHaveBeenCalled()
  })

  it('accord donné, ou administrateur : aucun refus', async () => {
    h.accepted = true
    expect(await termsRequiredResponse({ id: 'u1', role: 'VENDOR' })).toBeNull()
    h.accepted = false
    expect(await termsRequiredResponse({ id: 'u1', role: 'ADMIN' })).toBeNull()
  })
})

describe('pages du tableau de bord', () => {
  const CLIENT = ['app/dashboard/api-keys/page.tsx', 'app/dashboard/return-policy/page.tsx']
  const pages = files('app/dashboard', /^page\.tsx$/)

  it.each(pages)('%s : redirigée vers l’écran d’accord', async (file) => {
    // Une page client est arrêtée par son layout serveur.
    const isClient = /^\s*["']use client["']/.test(source(file))
    expect(isClient).toBe(CLIENT.includes(file))
    const target = isClient ? file.replace('page.tsx', 'layout.tsx') : file
    const { default: Component } = await import(join(ROOT, target))
    await expect(Component({ params: Promise.resolve({ claimId: 'c1' }), searchParams: Promise.resolve({}), children: null }))
      .rejects.toThrow(BLOCKED)
    expect(h.other).not.toHaveBeenCalled()
  }, 30_000)

  it('le layout aussi', async () => {
    const { default: Layout } = await import('@/app/dashboard/layout')
    await expect(Layout({ children: null })).rejects.toThrow(BLOCKED)
  })
})

describe('actions du tableau de bord', () => {
  // Arguments valides : sinon l'action les refuse avant même de chercher la boutique.
  const form = new FormData()
  const ARGS: Record<string, unknown[]> = {
    connectDeliveryAction: ['YALIDINE', form],
    disconnectDeliveryAction: ['YALIDINE'],
    enableTrackingAction: ['YALIDINE'],
    prepareLogisticsAction: ['c1', 'EXCHANGE'],
    searchCatalogAction: ['c1', 'sac'],
    createLogisticsAction: ['c1', { type: 'EXCHANGE', amount: 0, feePayer: 'VENDOR' }],
    confirmManualStepAction: ['c1', 'op1'],
    retryValidationAction: ['c1', 'op1'],
    disconnectAction: ['lien1'],
    cancelRefusalAction: ['CMD-1'],
  }
  const actions = files('app/dashboard', /actions\.ts$/)

  it.each(actions)('%s : chaque action redirige vers l’écran d’accord', async (file) => {
    const mod = await import(join(ROOT, file)) as Record<string, (...a: unknown[]) => Promise<unknown>>
    const names = [...source(file).matchAll(/export async function (\w+)/g)].map((m) => m[1])
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      await expect(mod[name](...(ARGS[name] ?? [form])), name).rejects.toThrow(BLOCKED)
    }
    expect(h.other).not.toHaveBeenCalled()
  }, 30_000)
})

describe('page demandée', () => {
  const target = async (path: string | null) => {
    h.path = path
    return requireTermsAccepted({ id: 'u1', role: 'VENDOR' }).then(() => null, (e: Error) => e.message)
  }

  it('gardée si c’est une page du tableau de bord', async () => {
    expect(await target('/dashboard/claims/c1')).toBe(`${BLOCKED}?suite=%2Fdashboard%2Fclaims%2Fc1`)
  })

  it.each(['https://pirate.test', '//pirate.test', '/dashboard/../admin', '/admin', null])(
    'ignorée sinon : %s', async (path) => { expect(await target(path)).toBe(BLOCKED) })

  it('proxy : pose l’adresse réelle, même si le navigateur envoie la sienne', async () => {
    const authorized = authConfig.callbacks!.authorized!
    const request = (path: string) => new NextRequest(`https://app.test${path}`, { headers: { 'x-dashboard-path': '/dashboard/faux' } })
    const ok = await authorized({ request: request('/dashboard/claims?q=Nom'), auth: session() as unknown as Session })
    expect((ok as Response).headers.get('x-middleware-request-x-dashboard-path')).toBe('/dashboard/claims')
    // Sans session : comportement d'avant, NextAuth renvoie vers la connexion.
    expect(await authorized({ request: request('/dashboard/claims'), auth: null })).toBe(false)
    expect(await authorized({ request: request('/admin'), auth: null })).toBe(false)
  })
})
