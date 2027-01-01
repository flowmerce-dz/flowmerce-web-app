// Conditions d'utilisation : la page publique et les liens qui y mènent.
import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@/components/layout/SiteHeader', () => ({ SiteHeader: () => null }))

import TermsPage, { metadata } from '@/app/conditions/page'
import PrivacyPage from '@/app/confidentialite/page'
import sitemap from '@/app/sitemap'
import robots from '@/app/robots'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { CONTACT } from '@/lib/contact'
import { TERMS_UPDATED_AT, TERMS_VERSION } from '@/lib/terms'

const mainOf = (html: string) => html.slice(html.indexOf('<main'), html.indexOf('</main>'))
const main = mainOf(renderToStaticMarkup(<TermsPage />))

describe('page /conditions', () => {
  it('est indexable : titre, adresse canonique, sitemap, robots', () => {
    expect(metadata).toMatchObject({ title: 'Conditions d’utilisation', alternates: { canonical: '/conditions' } })
    expect(metadata.robots).toBeUndefined()
    expect(sitemap().map((e) => e.url)).toContain('https://www.flowmerce-dz.com/conditions')
    expect(JSON.stringify(robots().rules)).not.toContain('conditions')
  })

  it('le sommaire mène aux treize sections, dans l’ordre', () => {
    const links = [...main.matchAll(/<a href="#([^"]+)"/g)].map((m) => m[1])
    expect(links).toHaveLength(13)
    expect([...main.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1])).toEqual(links)
  })

  it('la date affichée est la version enregistrée avec l’accord', () => {
    expect(main).toContain(`<time dateTime="${TERMS_VERSION}">${TERMS_UPDATED_AT.label}</time>`)
  })

  it('liens : contact, politique de confidentialité, et retour depuis celle-ci', () => {
    expect(main).toContain(`href="mailto:${CONTACT.email}"`)
    expect(main).toContain('href="/confidentialite"')
    expect(mainOf(renderToStaticMarkup(<PrivacyPage />))).toMatch(/href="\/conditions"[^>]*>Conditions d’utilisation/)
  })

  it('pied de page : juste après la politique de confidentialité', () => {
    expect(renderToStaticMarkup(<SiteFooter />).replace(/<[^>]+>/g, '|'))
      .toMatch(/Politique de confidentialité\|+Conditions d’utilisation/)
  })
})
