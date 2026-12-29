// Page « Connexions » de l'admin et retrait de l'espace partenaire et du
// programme pour entreprises externes.
//
// Vérifie : pages supprimées en 404, plus aucun lien vers elles (pied de page,
// documentation, sitemap, admin, code source), et la fiche d'une connexion
// selon son état (secret à générer, à remplacer, suspendue, plateforme publique).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const RELAY = 'https://www.flowmerce-dz.com/connect/retour-boutique'
const CALLBACK = 'https://youcan.flowmerce-dz.com/flowmerce/callback'

const m = vi.hoisted(() => ({
  getSessionServer: vi.fn(),
  prisma: {
    user:       { findUnique: vi.fn() },
    partnerApp: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

class NotFound extends Error {}

vi.mock('next/navigation', () => ({
  notFound: () => { throw new NotFound('NEXT_HTTP_ERROR_FALLBACK;404') },
  redirect: (to: string) => { throw new Error(`redirect:${to}`) },
  usePathname: () => '/admin/partenaires',
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}))
vi.mock('@/components/layout/SiteHeader', () => ({ SiteHeader: () => null }))
vi.mock('next/image', () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: m.getSessionServer }))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/partners/links', () => ({ ACTIVATED_LINK: {}, revokeLink: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

const ROOT = path.resolve(__dirname, '../..')
const REMOVED = [
  '/espace-partenaire',
  '/devenir-partenaire',
  '/docs/developpeurs/partenaires',
  '/admin/partenaires/demandes',
  '/api/partner-applications',
]

const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((x) => x[1])
function expectNoRemovedLink(html: string) {
  for (const href of hrefs(html)) {
    for (const gone of REMOVED) expect(href.startsWith(gone), `lien vers ${href}`).toBe(false)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://www.flowmerce-dz.com')
  m.getSessionServer.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } })
  m.prisma.user.findUnique.mockResolvedValue({ role: 'ADMIN' })
  m.prisma.partnerApp.findMany.mockResolvedValue([])
})

describe('pages supprimées : 404', () => {
  it('aucun fichier de route ne les sert plus', () => {
    for (const route of REMOVED) {
      const dir = path.join(ROOT, 'app', route)
      for (const file of ['page.tsx', 'page.ts', 'route.ts', 'route.tsx']) {
        expect(existsSync(path.join(dir, file)), `${route}/${file}`).toBe(false)
      }
    }
  })

  it('aucune route dynamique ne les rattrape à la racine ni sous /docs', () => {
    for (const dir of ['app', 'app/docs', 'app/docs/developpeurs', 'app/api']) {
      const dynamic = readdirSync(path.join(ROOT, dir)).filter((n) => n.startsWith('['))
      expect(dynamic, dir).toEqual([])
    }
  })

  it('/admin/partenaires/demandes tombe sur la fiche [id], qui répond 404', async () => {
    m.prisma.partnerApp.findUnique.mockResolvedValue(null)
    const { default: Page } = await import('@/app/admin/partenaires/[id]/page')
    await expect(Page({ params: Promise.resolve({ id: 'demandes' }) })).rejects.toBeInstanceOf(NotFound)
  })
})

describe('plus aucun lien vers les pages supprimées', () => {
  it('sitemap et PUBLIC_PATHS', async () => {
    const { default: sitemap } = await import('@/app/sitemap')
    const urls = sitemap().map((e) => e.url)
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) expect(url).not.toContain('partenaire')

    const { PUBLIC_PATHS } = await import('@/lib/seo')
    expect(PUBLIC_PATHS).toContain('/docs/developpeurs')
    for (const p of PUBLIC_PATHS) expect(p).not.toContain('partenaire')
  })

  it('pied de page', async () => {
    const { SiteFooter } = await import('@/components/layout/SiteFooter')
    const html = renderToStaticMarkup(<SiteFooter />)
    expect(html).toContain('href="/a-propos"')
    expect(html).not.toContain('Devenir partenaire')
    expectNoRemovedLink(html)
  })

  it('documentation : onglets, page développeur, page marchand', async () => {
    const { DocsTabs } = await import('@/components/docs/DocsTabs')
    expect(hrefs(renderToStaticMarkup(<DocsTabs active="developpeurs" />))).toEqual(['/docs', '/docs/developpeurs'])

    const { DeveloperDocs } = await import('@/components/docs/DeveloperDocs')
    expectNoRemovedLink(renderToStaticMarkup(<DeveloperDocs />))

    const { default: Merchant } = await import('@/app/docs/page')
    expectNoRemovedLink(renderToStaticMarkup(<Merchant />))
  })

  it('admin : menu et liste des connexions', async () => {
    const { AdminNav } = await import('@/components/admin/AdminNav')
    const nav = renderToStaticMarkup(<AdminNav />)
    expect(nav).toContain('Connexions')
    expect(nav).not.toContain('Applications')
    expectNoRemovedLink(nav)

    const { default: List } = await import('@/app/admin/partenaires/page')
    const list = renderToStaticMarkup(await List())
    expect(list).toContain('Connexions')
    expect(list).not.toContain('Demandes')
    expect(list).not.toContain('E-mail de contact')
    expectNoRemovedLink(list)
  })

  it('code source : aucune adresse supprimée dans app, components, lib', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name)
        if (statSync(full).isDirectory()) return walk(full)
        return /\.(ts|tsx)$/.test(name) ? [path.relative(ROOT, full)] : []
      })
    const files = ['app', 'components', 'lib'].flatMap((d) => walk(path.join(ROOT, d)))
    expect(files.length).toBeGreaterThan(50)
    const offenders = files.filter((f) => {
      const src = readFileSync(path.join(ROOT, f), 'utf8')
      return REMOVED.some((p) => src.includes(p)) || src.includes('partner-program') || src.includes('partners/portal')
    })
    expect(offenders).toEqual([])
  })
})

describe('fiche d’une connexion', () => {
  async function render(over: { redirectUris?: string[]; status?: string; secretSetAt?: Date | null } = {}) {
    m.prisma.partnerApp.findUnique.mockResolvedValue({
      id: 'app-1', name: 'YouCan', logoUrl: null, website: null, clientId: 'fmc_x',
      redirectUris: [CALLBACK], status: 'APPROVED', createdAt: new Date('2026-12-23'), secretSetAt: null,
      links: [],
      ...over,
    })
    const { default: Page } = await import('@/app/admin/partenaires/[id]/page')
    return renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'app-1' }) }))
  }

  it('ne lit jamais secretHash ni contactEmail', async () => {
    await render()
    const { select } = m.prisma.partnerApp.findUnique.mock.calls[0][0]
    expect(select).not.toHaveProperty('secretHash')
    expect(select).not.toHaveProperty('contactEmail')
    expect(select).not.toHaveProperty('account')
  })

  it('sans secret : « Générer le secret », confirmation sans avertissement de remplacement', async () => {
    const html = await render()
    expect(html).toContain('Générer le secret')
    expect(html).not.toContain('Remplacer le secret')
    expect(html).toContain('Pas encore généré.')
    expect(html).toContain('<dialog')
    expect(html).toContain('Générer le secret ?')
  })

  it('avec secretSetAt : « Remplacer le secret » et la confirmation prévient des trois effets', async () => {
    const html = await render({ secretSetAt: new Date('2026-12-24') })
    expect(html).toContain('Remplacer le secret')
    expect(html).not.toContain('>Générer le secret<')
    expect(html).toContain('Remplacer le secret ?')
    expect(html).toContain('ancien secret cesse de marcher tout de suite')
    expect(html).toContain('boutiques déjà connectées continuent')
    expect(html).toContain('Aucune nouvelle boutique ne peut se connecter tant que le nouveau secret n&#x27;est pas mis à jour dans Vercel')
  })

  it('suspendue : aucun bouton de secret', async () => {
    const html = await render({ status: 'SUSPENDED', secretSetAt: new Date('2026-12-24') })
    expect(html).not.toContain('Générer le secret')
    expect(html).not.toContain('Remplacer le secret')
    expect(html).not.toContain('<dialog')
    expect(html).toContain('réactivez-la pour générer un secret')
  })

  it('plateforme publique : « Cette connexion n’a pas besoin de secret », aucun bouton', async () => {
    const html = await render({ redirectUris: [RELAY] })
    expect(html).toContain('Cette connexion n&#x27;a pas besoin de secret.')
    expect(html).not.toContain('Générer le secret')
    expect(html).not.toContain('Remplacer le secret')
    expect(html).not.toContain('<dialog')
  })

  it('plus d’invitation, d’« Espace partenaire » ni d’« E-mail de contact »', async () => {
    const html = await render()
    expect(html).not.toMatch(/invitation/i)
    expect(html).not.toContain('Espace partenaire')
    expect(html).not.toContain('E-mail de contact')
    expect(html).toContain('aria-label="Retour aux connexions"')
  })
})
