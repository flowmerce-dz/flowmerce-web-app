// Menu du tableau de bord vendeur : « Clés API » et « Applications » selon l'origine du compte.

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }))

import { AdminNav } from '@/components/admin/AdminNav'
import { DashboardNav } from '@/components/layout/DashboardNav'

const links = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])

describe('DashboardNav', () => {
  it('compte partenaire : Applications, pas de Clés API', () => {
    const hrefs = links(renderToStaticMarkup(<DashboardNav isAdmin={false} integration={{ apiKeys: false, applications: true }} />))
    expect(hrefs).toContain('/dashboard/applications')
    expect(hrefs).not.toContain('/dashboard/api-keys')
  })

  it('compte clé API : Clés API, pas d’Applications', () => {
    const hrefs = links(renderToStaticMarkup(<DashboardNav isAdmin={false} integration={{ apiKeys: true, applications: false }} />))
    expect(hrefs).toContain('/dashboard/api-keys')
    expect(hrefs).not.toContain('/dashboard/applications')
  })

  it('« Clients signalés » est dans « Activité », juste sous « Clients »', () => {
    const html = renderToStaticMarkup(<DashboardNav isAdmin={false} integration={{ apiKeys: false, applications: false }} />)
    const hrefs = links(html.slice(html.indexOf('nav-activite'), html.indexOf('nav-configuration')))
    expect(hrefs.slice(1, 3)).toEqual(['/dashboard/customers', '/dashboard/refusals'])
    expect(html).toContain('Clients signalés')
  })

  it('les autres liens restent', () => {
    const hrefs = links(renderToStaticMarkup(<DashboardNav isAdmin={false} integration={{ apiKeys: false, applications: false }} />))
    expect(hrefs).toEqual(expect.arrayContaining(['/dashboard', '/dashboard/return-policy', '/dashboard/claims', '/dashboard/customers']))
  })
})

describe('AdminNav', () => {
  it('groupe « Gestion » : Connexions, à l’adresse /admin/partenaires', () => {
    const html = renderToStaticMarkup(<AdminNav />)
    expect(links(html)).toContain('/admin/partenaires')
    expect(html).toContain('Connexions')
    expect(html).not.toContain('Applications')
    expect(html).not.toContain('Partenaires')
  })
})
