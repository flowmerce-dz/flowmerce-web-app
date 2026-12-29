// Programme partenaires masqué (lib/partner-program.ts, valeur réelle : false).
//
// Vérifie ce qu'un visiteur, un robot ou un admin rencontre : pages en 404,
// API des candidatures en 404 sans écriture ni e-mail, aucun lien vers les
// pages masquées (pied de page, documentation, sitemap, espace partenaire,
// admin), et la connexion des apps laissée intacte. Le programme ouvert est
// testé dans partner-program-open.test.tsx.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  appCreate: vi.fn(),
  appCount: vi.fn(),
  appFindMany: vi.fn(),
  appFindUnique: vi.fn(),
  appUpdate: vi.fn(),
  partnerFindMany: vi.fn(),
  partnerCreate: vi.fn(),
  userFind: vi.fn(),
  sendEmail: vi.fn(),
  rateLimit: vi.fn(),
  getSession: vi.fn(),
  readPortalSession: vi.fn(),
}))

class NotFound extends Error {}

vi.mock('next/navigation', () => ({
  notFound: () => { throw new NotFound('NEXT_HTTP_ERROR_FALLBACK;404') },
  redirect: (to: string) => { throw new Error(`redirect:${to}`) },
  usePathname: () => '/admin/partenaires',
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'session' }) }),
  headers: async () => new Headers(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={rest.className}>{children}</a>
  ),
}))
vi.mock('next/image', () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }))
vi.mock('@/components/layout/SiteHeader', () => ({ SiteHeader: () => null }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerApplication: {
      create: h.appCreate, count: h.appCount, findMany: h.appFindMany,
      findUnique: h.appFindUnique, update: h.appUpdate,
    },
    partnerApp: { findMany: h.partnerFindMany, create: h.partnerCreate },
    user: { findUnique: h.userFind },
  },
}))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: h.sendEmail,
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.rateLimit }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.dz' } }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: h.getSession }))
vi.mock('@/lib/partners/portal', () => ({
  PORTAL_COOKIE: 'fp_portal',
  readPortalSession: h.readPortalSession,
  invitePartner: vi.fn(),
}))
vi.mock('@/components/partners/portal/PortalFrame', () => ({
  PortalFrame: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))
vi.mock('@/components/partners/portal/SecretPanel', () => ({ SecretPanel: () => null }))
vi.mock('@/components/partners/portal/LoginForm', () => ({ LoginForm: () => null }))
vi.mock('@/app/espace-partenaire/actions', () => ({ logoutAction: vi.fn() }))
vi.mock('@/app/admin/partenaires/PartnerForm', () => ({ PartnerForm: () => <form /> }))

import { PARTNER_PROGRAM_ENABLED } from '@/lib/partner-program'

const ROOT = path.resolve(__dirname, '../..')
const HIDDEN = ['/devenir-partenaire', '/docs/developpeurs/partenaires', '/admin/partenaires/demandes']

const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
function expectNoHiddenLink(html: string) {
  for (const href of hrefs(html)) {
    for (const hidden of HIDDEN) expect(href.startsWith(hidden), `lien vers ${href}`).toBe(false)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.rateLimit.mockResolvedValue(true)
  h.getSession.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } })
  h.userFind.mockResolvedValue({ role: 'ADMIN' })
  h.partnerFindMany.mockResolvedValue([])
  h.readPortalSession.mockResolvedValue({
    email: 'dev@flowmerce.dz',
    partner: { name: 'Flowmerce YouCan', status: 'APPROVED', clientId: 'fpc_1', redirectUris: [], secretSetAt: null },
  })
})

it('la constante vaut false', () => {
  expect(PARTNER_PROGRAM_ENABLED).toBe(false)
})

describe('pages masquées : 404', () => {
  it('/devenir-partenaire', async () => {
    const { default: Page, metadata } = await import('@/app/devenir-partenaire/page')
    expect(() => Page()).toThrow(NotFound)
    expect(metadata).toEqual({})
  })

  it('/docs/developpeurs/partenaires', async () => {
    const { default: Page, metadata } = await import('@/app/docs/developpeurs/partenaires/page')
    expect(() => Page()).toThrow(NotFound)
    expect(metadata).toEqual({})
  })

  it('/admin/partenaires/demandes, avant toute lecture en base', async () => {
    const { default: Page } = await import('@/app/admin/partenaires/demandes/page')
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow(NotFound)
    expect(h.appFindMany).not.toHaveBeenCalled()
    expect(h.appCount).not.toHaveBeenCalled()
  })

  it('/admin/partenaires/demandes/[id], avant toute lecture en base', async () => {
    const { default: Page } = await import('@/app/admin/partenaires/demandes/[id]/page')
    await expect(Page({ params: Promise.resolve({ id: 'app-1' }) })).rejects.toThrow(NotFound)
    expect(h.appFindUnique).not.toHaveBeenCalled()
  })
})

describe('POST /api/partner-applications : 404', () => {
  const valid = {
    companyName: 'Sites SARL', platformName: 'Flowmerce Sites', website: 'https://sites.example.dz',
    contactName: 'Karim Haddad', email: 'karim@sites.dz', phone: '',
    shopCount: '51-200', technology: 'custom', message: 'Nous hébergeons 120 boutiques algériennes.',
  }

  it('sans rien enregistrer, compter ni envoyer', async () => {
    const { POST } = await import('@/app/api/partner-applications/route')
    const res = await POST(new NextRequest('http://localhost/api/partner-applications', {
      method: 'POST', body: JSON.stringify(valid), headers: { 'x-forwarded-for': '1.2.3.4' },
    }))
    expect(res.status).toBe(404)
    expect(h.appCreate).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(h.rateLimit).not.toHaveBeenCalled()
  })

  it('même avec un corps invalide : 404, pas 400', async () => {
    const { POST } = await import('@/app/api/partner-applications/route')
    const res = await POST(new NextRequest('http://localhost/api/partner-applications', { method: 'POST', body: '{' }))
    expect(res.status).toBe(404)
  })
})

describe('admin : candidatures invisibles et inactives', () => {
  it('page Applications : titre renommé, ni onglet « Demandes » ni compteur', async () => {
    const { default: Page } = await import('@/app/admin/partenaires/page')
    const html = renderToStaticMarkup(await Page())
    expect(html).toContain('<h1 class="text-sm font-semibold text-ink">Applications</h1>')
    expect(html).not.toContain('Demandes')
    expect(html).not.toContain('Partenaires')
    expectNoHiddenLink(html)
    expect(h.appCount).not.toHaveBeenCalled()
  })

  it('menu : « Applications » à l’adresse /admin/partenaires', async () => {
    const { AdminNav } = await import('@/components/admin/AdminNav')
    const html = renderToStaticMarkup(<AdminNav />)
    expect(html).toContain('href="/admin/partenaires"')
    expect(html).toContain('Applications')
    expect(html).not.toContain('Partenaires')
  })

  it('updateApplicationAction n’écrit rien', async () => {
    const { updateApplicationAction } = await import('@/app/admin/partenaires/demandes/actions')
    const fd = new FormData()
    fd.set('id', 'app-1')
    fd.set('status', 'DECLINED')
    await updateApplicationAction(fd)
    expect(h.appFindUnique).not.toHaveBeenCalled()
    expect(h.appUpdate).not.toHaveBeenCalled()
  })

  it('acceptApplicationAction refuse sans créer d’application', async () => {
    const { acceptApplicationAction } = await import('@/app/admin/partenaires/actions')
    const r = await acceptApplicationAction('app-1', null, new FormData())
    expect(r).toEqual({ error: 'Les candidatures sont fermées.' })
    expect(h.partnerCreate).not.toHaveBeenCalled()
    expect(h.appUpdate).not.toHaveBeenCalled()
  })
})

describe('aucun lien vers les pages masquées', () => {
  it('sitemap', async () => {
    const { default: sitemap } = await import('@/app/sitemap')
    const urls = sitemap().map((e) => e.url)
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) {
      expect(url).not.toContain('partenaire')
    }
  })

  it('lib/seo.ts : PUBLIC_PATHS', async () => {
    const { PUBLIC_PATHS } = await import('@/lib/seo')
    expect(PUBLIC_PATHS).not.toContain('/devenir-partenaire')
    expect(PUBLIC_PATHS).not.toContain('/docs/developpeurs/partenaires')
    expect(PUBLIC_PATHS).toContain('/docs/developpeurs')
  })

  it('pied de page', async () => {
    const { SiteFooter } = await import('@/components/layout/SiteFooter')
    const html = renderToStaticMarkup(<SiteFooter />)
    expect(html).toContain('href="/a-propos"')
    expect(html).not.toContain('Devenir partenaire')
    expectNoHiddenLink(html)
  })

  it('documentation : onglets et page développeur', async () => {
    const { DocsTabs } = await import('@/components/docs/DocsTabs')
    const tabs = renderToStaticMarkup(<DocsTabs active="developpeurs" />)
    expect(hrefs(tabs)).toEqual(['/docs', '/docs/developpeurs'])

    const { DeveloperDocs } = await import('@/components/docs/DeveloperDocs')
    expectNoHiddenLink(renderToStaticMarkup(<DeveloperDocs />))

    const { default: Merchant } = await import('@/app/docs/page')
    expectNoHiddenLink(renderToStaticMarkup(<Merchant />))
  })

  it('espace partenaire : accueil et connexion', async () => {
    const { default: Portal } = await import('@/app/espace-partenaire/page')
    const portal = renderToStaticMarkup(await Portal())
    expect(portal).toContain('Flowmerce YouCan')
    expect(portal).not.toContain('Lire le guide')
    expectNoHiddenLink(portal)

    h.readPortalSession.mockResolvedValue(null)
    const { default: Login } = await import('@/app/espace-partenaire/connexion/page')
    const login = renderToStaticMarkup(await Login())
    expect(login).toContain('Espace partenaire')
    expect(login).not.toContain('candidature')
    expectNoHiddenLink(login)
  })

  it('espace partenaire : non indexé', async () => {
    for (const mod of [
      await import('@/app/espace-partenaire/page'),
      await import('@/app/espace-partenaire/connexion/page'),
      await import('@/app/espace-partenaire/activation/page'),
    ]) {
      expect(mod.metadata.robots).toEqual({ index: false, follow: false })
    }
  })
})

// Filet statique : un fichier qui écrit l'adresse d'une page masquée doit soit
// lire la constante, soit n'être affiché que par une page masquée.
describe('code source', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) return walk(full)
      return /\.(ts|tsx)$/.test(name) ? [path.relative(ROOT, full)] : []
    })
  const files = ['app', 'components', 'lib'].flatMap((d) => walk(path.join(ROOT, d)))
  const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8')

  // Fichiers servis uniquement par une page ou une API masquée, ou qui
  // déclarent les adresses (lib/partner-program.ts).
  const ONLY_BEHIND_HIDDEN = new Set([
    'lib/partner-program.ts',
    'app/admin/partenaires/demandes/page.tsx',
    'components/docs/PartnerDocs.tsx',
    'lib/partners/applications.ts', // e-mails envoyés par l'API des candidatures seulement
  ])

  it('tout lien vers une page masquée passe par PARTNER_PROGRAM_ENABLED', () => {
    const offenders = files.filter((f) => {
      const src = read(f)
      const links = HIDDEN.some((p) => src.includes(`"${p}`) || src.includes(`'${p}`) || src.includes(`\`${p}`) || src.includes(`}${p}`))
      return links && !ONLY_BEHIND_HIDDEN.has(f) && !src.includes('PARTNER_PROGRAM_ENABLED')
    })
    expect(offenders).toEqual([])
  })

  it('PartnerDocs et le formulaire de candidature ne sont rendus que par les pages masquées', () => {
    const importers = (mod: string) => files.filter((f) => read(f).includes(mod))
    expect(importers("from '@/components/docs/PartnerDocs'")).toEqual(['app/docs/developpeurs/partenaires/page.tsx'])
    expect(importers('from "@/components/partners/PartnerApplyForm"')).toEqual(['app/devenir-partenaire/page.tsx'])
  })

  it('connexion des apps : lib/partners, /connect, /api/partners et /dashboard/applications ignorent la constante', () => {
    const untouched = files.filter((f) =>
      /^(lib\/partners\/|app\/connect\/|app\/api\/partners\/|app\/dashboard\/applications\/)/.test(f))
    expect(untouched.length).toBeGreaterThan(10)
    for (const f of untouched) expect(read(f), f).not.toContain('partner-program')
  })
})
