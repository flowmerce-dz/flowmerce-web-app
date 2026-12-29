// Programme partenaires rouvert (PARTNER_PROGRAM_ENABLED = true, simulé ici).
//
// Garantit qu'il suffit de passer la constante à true : pages, liens, sitemap
// et onglet « Demandes » de l'admin reviennent. Le comportement de l'API des
// candidatures programme ouvert est testé dans
// __tests__/api/partner-applications.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const h = vi.hoisted(() => ({
  appCount: vi.fn(),
  appFindMany: vi.fn(),
  partnerFindMany: vi.fn(),
  getSession: vi.fn(),
  readPortalSession: vi.fn(),
}))

vi.mock('@/lib/partner-program', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/partner-program')>()),
  PARTNER_PROGRAM_ENABLED: true,
}))
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_HTTP_ERROR_FALLBACK;404') },
  redirect: (to: string) => { throw new Error(`redirect:${to}`) },
  usePathname: () => '/admin/partenaires',
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'session' }) }) }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={rest.className}>{children}</a>
  ),
}))
vi.mock('next/image', () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }))
vi.mock('@/components/layout/SiteHeader', () => ({ SiteHeader: () => null }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerApplication: { count: h.appCount, findMany: h.appFindMany },
    partnerApp: { findMany: h.partnerFindMany },
  },
}))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.dz' } }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: h.getSession }))
vi.mock('@/lib/partners/portal', () => ({ PORTAL_COOKIE: 'fp_portal', readPortalSession: h.readPortalSession }))
vi.mock('@/components/partners/portal/PortalFrame', () => ({
  PortalFrame: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))
vi.mock('@/components/partners/portal/SecretPanel', () => ({ SecretPanel: () => null }))
vi.mock('@/components/partners/portal/LoginForm', () => ({ LoginForm: () => null }))
vi.mock('@/components/partners/PartnerApplyForm', () => ({ PartnerApplyForm: () => <form /> }))
vi.mock('@/app/espace-partenaire/actions', () => ({ logoutAction: vi.fn() }))
vi.mock('@/app/admin/partenaires/PartnerForm', () => ({ PartnerForm: () => <form /> }))

beforeEach(() => {
  vi.clearAllMocks()
  h.getSession.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } })
  h.partnerFindMany.mockResolvedValue([])
  h.appCount.mockResolvedValue(3)
  h.appFindMany.mockResolvedValue([])
})

describe('programme ouvert', () => {
  it('les deux pages publiques s’affichent, avec leurs métadonnées', async () => {
    const apply = await import('@/app/devenir-partenaire/page')
    expect(renderToStaticMarkup(apply.default())).toContain('Proposez Flowmerce à vos vendeurs.')
    expect(apply.metadata.alternates?.canonical).toBe('/devenir-partenaire')

    const docs = await import('@/app/docs/developpeurs/partenaires/page')
    expect(renderToStaticMarkup(docs.default())).toContain('href="/devenir-partenaire"')
    expect(docs.metadata.alternates?.canonical).toBe('/docs/developpeurs/partenaires')
  })

  it('sitemap, pied de page et onglets de la documentation', async () => {
    const { default: sitemap } = await import('@/app/sitemap')
    const urls = sitemap().map((e) => e.url)
    expect(urls).toContain('https://www.flowmerce-dz.com/devenir-partenaire')
    expect(urls).toContain('https://www.flowmerce-dz.com/docs/developpeurs/partenaires')

    const { SiteFooter } = await import('@/components/layout/SiteFooter')
    expect(renderToStaticMarkup(<SiteFooter />)).toContain('href="/devenir-partenaire"')

    const { DocsTabs } = await import('@/components/docs/DocsTabs')
    expect(renderToStaticMarkup(<DocsTabs active="marchand" />)).toContain('href="/docs/developpeurs/partenaires"')
  })

  it('espace partenaire : guide et candidature de nouveau proposés', async () => {
    h.readPortalSession.mockResolvedValue({
      email: 'dev@flowmerce.dz',
      partner: { name: 'Flowmerce YouCan', status: 'APPROVED', clientId: 'fpc_1', redirectUris: [], secretSetAt: null },
    })
    const { default: Portal } = await import('@/app/espace-partenaire/page')
    expect(renderToStaticMarkup(await Portal())).toContain('href="/docs/developpeurs/partenaires"')

    h.readPortalSession.mockResolvedValue(null)
    const { default: Login } = await import('@/app/espace-partenaire/connexion/page')
    expect(renderToStaticMarkup(await Login())).toContain('href="/devenir-partenaire"')
  })

  it('admin : onglet « Demandes » et compteur', async () => {
    const { default: Page } = await import('@/app/admin/partenaires/page')
    const html = renderToStaticMarkup(await Page())
    expect(html).toContain('href="/admin/partenaires/demandes"')
    expect(html).toContain('Demandes')
    expect(html).toContain('>3</span>')

    const { default: Requests } = await import('@/app/admin/partenaires/demandes/page')
    expect(renderToStaticMarkup(await Requests({ searchParams: Promise.resolve({}) }))).toContain('Candidatures partenaires')
  })
})
