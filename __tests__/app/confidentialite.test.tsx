// Politique de confidentialité : la page, et chaque endroit qui doit y mener.
import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@/components/layout/SiteHeader', () => ({ SiteHeader: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/env', () => ({ env: {} }))
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn() } }))
vi.mock('@/lib/customer-history', () => ({
  CUSTOMER_SESSION_TTL_MS: 600_000, readCustomerSession: async () => null, getCustomerHistory: vi.fn(),
}))
vi.mock('@/app/mes-retours/actions', () => ({}))

import PrivacyPage, { metadata } from '@/app/confidentialite/page'
import sitemap from '@/app/sitemap'
import robots from '@/app/robots'
import { ConsentBlock } from '@/app/return/[token]/consent-block'
import { ContactForm } from '@/components/contact/ContactForm'
import { WaitlistForm } from '@/components/waitlist/WaitlistForm'
import { SiteFooter } from '@/components/layout/SiteFooter'
import MyReturnsPage from '@/app/mes-retours/page'
import { CONTACT } from '@/lib/contact'

const page = renderToStaticMarkup(<PrivacyPage />)
const main = page.slice(page.indexOf('<main'), page.indexOf('</main>'))

describe('page /confidentialite', () => {
  it('est indexable : titre, adresse canonique, sitemap, robots', () => {
    expect(metadata).toMatchObject({
      title: 'Politique de confidentialité', alternates: { canonical: '/confidentialite' },
    })
    expect(metadata.robots).toBeUndefined()
    expect(sitemap().map((e) => e.url)).toContain('https://www.flowmerce-dz.com/confidentialite')
    expect(JSON.stringify(robots().rules)).not.toContain('confidentialite')
  })

  it('le sommaire mène aux onze sections, dans l’ordre', () => {
    const links = [...main.matchAll(/<a href="#([^"]+)"/g)].map((m) => m[1])
    const sections = [...main.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1])
    expect(links).toHaveLength(11)
    expect(sections).toEqual(links)
  })

  it('coordonnées de lib/contact.ts, cliquables', () => {
    expect(main).toContain(`href="mailto:${CONTACT.email}"`)
    expect(main.match(new RegExp(`href="${CONTACT.formPath}"`, 'g'))).toHaveLength(2)
  })

  it('affiche la date de mise à jour', () => {
    expect(main).toContain('<time dateTime="2027-01-01">1er janvier 2027</time>')
  })
})

describe('liens vers la politique', () => {
  const noop = () => {}
  it.each([
    ['formulaire de réclamation', () => (
      <ConsentBlock companyName="Atlas" consent={false} trainingConsent={false} onConsent={noop} onTrainingConsent={noop} />
    )],
    ['formulaire de contact', () => <ContactForm />],
    ['liste d’attente', () => <WaitlistForm />],
    ['Mes retours', () => MyReturnsPage({ searchParams: Promise.resolve({}) })],
  ])('%s : nouvel onglet, la saisie est gardée', async (_label, element) => {
    const html = renderToStaticMarkup(await element())
    const link = html.match(/<a [^>]*href="\/confidentialite"[^>]*>[^<]*/)?.[0]
    expect(link).toContain('target="_blank"')
    expect(link).toContain('Lire la politique de confidentialité')
  })

  it('pied de page', () => {
    expect(renderToStaticMarkup(<SiteFooter />)).toMatch(/href="\/confidentialite"[^>]*>Politique de confidentialité/)
  })
})
