// Documentation publique : /docs (marchand) et /docs/developpeurs.
//
// Vérifie ce qu'un lecteur rencontre : titres dans l'ordre (aucun niveau
// sauté), liens internes vers des pages qui existent, ancres présentes, et
// les trois fonctions en production documentées (/mes-retours, Telegram,
// ajustement du score). Garde aussi ce qui ne doit pas être publié.
import { describe, it, expect, vi } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={rest.className}>{children}</a>
  ),
}))
// En-tête et pied de page : hors sujet (l'en-tête appelle auth()).
vi.mock('@/components/layout/SiteHeader', () => ({ SiteHeader: () => null }))
vi.mock('@/components/layout/SiteFooter', () => ({ SiteFooter: () => null }))

const ROOT = path.resolve(__dirname, '../..')

async function merchantHtml() {
  const { default: DocsMerchantPage } = await import('@/app/docs/page')
  return renderToStaticMarkup(<DocsMerchantPage />)
}

async function developerHtml() {
  const { DeveloperDocs } = await import('@/components/docs/DeveloperDocs')
  return renderToStaticMarkup(<DeveloperDocs />)
}

/** Texte visible, sans balises ni entités courantes. */
function textOf(html: string) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

/** Toutes les routes de pages de app/, segments dynamiques en joker. */
function pageRoutes(): RegExp[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) return walk(full)
      return name === 'page.tsx' || name === 'route.ts' ? [path.dirname(full)] : []
    })
  return walk(path.join(ROOT, 'app')).map((dir) => {
    const segments = path
      .relative(path.join(ROOT, 'app'), dir)
      .split(path.sep)
      .filter((s) => s && !/^\(.*\)$/.test(s))
      .map((s) => (/^\[.*\]$/.test(s) ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    return new RegExp(`^/${segments.join('/')}$`)
  })
}

const ROUTES = pageRoutes()

function checkHeadings(html: string) {
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]))
  expect(levels[0]).toBe(1)
  expect(levels.filter((l) => l === 1)).toHaveLength(1)
  levels.forEach((level, i) => {
    if (i > 0) expect(level, `h${levels[i - 1]} suivi de h${level}`).toBeLessThanOrEqual(levels[i - 1] + 1)
  })
}

function checkLinks(html: string) {
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
  for (const href of hrefs.filter((h) => h.startsWith('/'))) {
    const pathname = href.split(/[?#]/)[0].replace(/\/$/, '') || '/'
    expect(ROUTES.some((r) => r.test(pathname)), `lien interne ${href}`).toBe(true)
  }
  for (const href of hrefs.filter((h) => h.startsWith('#'))) {
    expect(html, `ancre ${href}`).toContain(`id="${href.slice(1)}"`)
  }
}

/** Adresses absolues écrites dans la source (scénarios A et B compris). */
function absoluteUrls(file: string) {
  return [...readFileSync(path.join(ROOT, file), 'utf8').matchAll(/https?:\/\/[^\s"'`<>)\\]+/g)].map((m) => m[0])
}

const NOT_PUBLISHED = [
  /mes-retours\/lien/,
  /href="\/r\//,
]

describe('/docs (marchand)', () => {
  it('titres dans l’ordre, liens internes valides', async () => {
    const html = await merchantHtml()
    checkHeadings(html)
    checkLinks(html)
  })

  it('documente /mes-retours : accès par code, ce que le client voit et ne voit jamais', async () => {
    const html = await merchantHtml()
    const text = textOf(html)
    expect(html).toContain('href="/mes-retours"')
    expect(text).toContain('https://www.flowmerce-dz.com/mes-retours')
    expect(text).toContain('code à 6 chiffres')
    expect(text).toContain('toutes les boutiques qui utilisent Flowmerce')
    expect(text).toMatch(/Ce qu’il ne voit jamais.*Son score de fraude.*Vos notes internes/)
  })

  it('documente Telegram, côté marchand et côté client', async () => {
    const html = await merchantHtml()
    const text = textOf(html)
    expect(html).toContain('href="/dashboard/notifications"')
    expect(text).toContain('« Connecter Telegram »')
    expect(text).toContain('« Suivre sur Telegram »')
    expect(text).toMatch(/Le client est prévenu Chaque décision part par e-mail au client, et sur Telegram/)
  })

  it('documente le score commun et l’ajustement, sans seuil de détection', async () => {
    const text = textOf(await merchantHtml())
    expect(text).toContain('le même dans toutes les boutiques Flowmerce')
    expect(text).toContain('même problème sur le même produit')
    expect(text).not.toMatch(/\d+\s*%/)
  })

  it('ne publie rien de ce qui n’est pas en production', async () => {
    const html = await merchantHtml()
    for (const re of NOT_PUBLISHED) expect(html).not.toMatch(re)
    expect(html).not.toMatch(/whatsapp/i)
  })

  it('adresses absolues sur le domaine de production', () => {
    for (const url of absoluteUrls('app/docs/page.tsx')) {
      expect(url).toMatch(/^https:\/\/www\.flowmerce-dz\.com\//)
    }
  })
})

describe('/docs/developpeurs', () => {
  it('titres dans l’ordre, liens internes et ancres valides', async () => {
    const html = await developerHtml()
    checkHeadings(html)
    checkLinks(html)
  })

  it('section « Suivi par le client » : adresse, aucun appel API, renvoi vers telegramUrl', async () => {
    const html = await developerHtml()
    const text = textOf(html)
    expect(html).toContain('id="suivi-client"')
    expect(text).toContain('https://www.flowmerce-dz.com/mes-retours')
    expect(text).toContain('Aucun appel API')
    expect(html).toContain('href="#a-telegram"')
    expect(html).toContain('id="a-telegram"')
  })

  it('ne publie rien de ce qui n’est pas en production', async () => {
    const html = await developerHtml()
    for (const re of NOT_PUBLISHED) expect(html).not.toMatch(re)
  })

  it('exemples sur https://www.flowmerce-dz.com et des routes qui existent', () => {
    const urls = absoluteUrls('components/docs/DeveloperDocs.tsx')
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) {
      if (url.startsWith('https://t.me/')) continue // lien d'exemple du bot client
      expect(url).toMatch(/^https:\/\/www\.flowmerce-dz\.com\//)
      const pathname = new URL(url).pathname.replace(/\/$/, '')
      expect(ROUTES.some((r) => r.test(pathname)), `route ${pathname}`).toBe(true)
    }
  })
})

describe('applications de boutique', () => {
  it.each([['/docs', merchantHtml], ['/docs/developpeurs', developerHtml]] as const)(
    '%s : les trois applications et ce qu’elles font, plus « bientôt disponible »',
    async (_path, render) => {
      const text = textOf(await render())
      expect(text).toContain('Votre boutique est sur Shopify, YouCan ou WooCommerce ?')
      for (const f of ['Réclamations.', 'Refus à la livraison.', 'Accès direct.']) expect(text).toContain(f)
      expect(text).not.toMatch(/bientôt disponible|disponible prochainement|en cours de développement/i)
    },
  )

  it('/docs : clé API et développeur réservés aux autres sites', async () => {
    const text = textOf(await merchantHtml())
    expect(text).toContain('inutile avec une application')
    expect(text).toContain('Sur un autre site : votre développeur')
  })
})
