// Accueil public : sections « boutiques » et « transporteurs ». Les
// transporteurs suivent le catalogue (`available`), sans copie des noms.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@/components/layout/SiteHeader', () => ({ SiteHeader: () => null }))

import HomePage from '@/app/page'
import { DELIVERY_PROVIDERS, type DeliveryProvider } from '@/lib/delivery/providers'

function section(id: string): string {
  const html = renderToStaticMarkup(<HomePage />)
  const start = html.indexOf(`<section id="${id}"`)
  expect(start, `section #${id}`).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf('</section>', start))
}
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')
/** Texte de chaque élément de la liste (nom, puis précision éventuelle). */
const items = (html: string) =>
  [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => text(m[1]).split('|').filter(Boolean))

const original = Object.fromEntries(Object.entries(DELIVERY_PROVIDERS).map(([k, v]) => [k, v.available]))
function setAvailable(provider: DeliveryProvider, available: boolean) {
  ;(DELIVERY_PROVIDERS[provider] as { available: boolean }).available = available
}
afterEach(() => {
  for (const [k, v] of Object.entries(original)) setAvailable(k as DeliveryProvider, v)
})

describe('accueil : boutiques et transporteurs compatibles', () => {
  it('affiche les 3 plateformes', () => {
    expect(items(section('boutiques'))).toEqual([['Shopify'], ['YouCan'], ['WooCommerce']])
  })

  it('affiche les 5 transporteurs, dans l’ordre', () => {
    expect(items(section('transporteurs'))).toEqual([
      ['Yalidine'], ['ZR Express'], ['NOEST Express'], ['Guepex'], ['Anderson', 'via Ecotrack'],
    ])
  })

  it('les deux sections précèdent la FAQ, fonds alternés', () => {
    const sections = [...renderToStaticMarkup(<HomePage />).matchAll(/<section([^>]*)>/g)].map((m) => m[1])
    const faq = sections.findIndex((s) => s.includes('id="faq"'))
    const last = sections.slice(faq - 3, faq + 1)
    expect(last.map((s) => s.match(/id="([^"]+)"/)?.[1])).toEqual([undefined, 'boutiques', 'transporteurs', 'faq'])
    expect(last.map((s) => s.includes('bg-paper-2'))).toEqual([false, true, false, true])
  })

  it('ne cite ni Zimou, ni MDM, ni DHD, ni World Express, ni un partenariat', () => {
    const both = section('boutiques') + section('transporteurs')
    expect(both).not.toMatch(/zimou|mdm|dhd|world\s?express/i)
    expect(text(both)).not.toMatch(/partenaire|officiel|certifié/i)
  })

  it.each([
    ['YALIDINE', 'Yalidine'], ['ZR_EXPRESS', 'ZR Express'], ['NOEST', 'NOEST Express'],
    ['GUEPEX', 'Guepex'], ['ECOTRACK', 'Anderson'],
  ] as const)('%s en available: false : retiré de la page', (provider, name) => {
    setAvailable(provider, false)
    const names = items(section('transporteurs')).map(([n]) => n)
    expect(names).toHaveLength(4)
    expect(names).not.toContain(name)
  })

  it('aucun lien externe : un CTA par section et la documentation de l’API', () => {
    const hrefs = [...(section('boutiques') + section('transporteurs')).matchAll(/href="([^"]+)"/g)].map((m) => m[1])
    expect(hrefs).toEqual(['/liste-attente', '/docs/developpeurs', '/contact'])
  })

  it('logos : fichier présent, alt vide, largeur et hauteur définies', () => {
    const imgs = [...(section('boutiques') + section('transporteurs')).matchAll(/<img[^>]*>/g)].map((m) => m[0])
    expect(imgs).toHaveLength(8)
    for (const img of imgs) {
      expect(img).toMatch(/alt=""/)
      expect(img).toMatch(/width="80"/)
      expect(img).toMatch(/height="80"/)
      const src = decodeURIComponent(img.match(/ src="([^"]+)"/)![1]).match(/\/logos\/[^&"]+/)![0]
      expect(existsSync(join(process.cwd(), 'public', src)), src).toBe(true)
    }
  })
})
