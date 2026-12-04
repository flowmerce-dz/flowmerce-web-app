// Menu repliable : l'état vient du cookie (rendu serveur) et les libellés
// restent lisibles par les lecteurs d'écran en mode réduit.

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }))

import { SidebarShell } from '@/components/layout/SidebarShell'
import { DashboardNav } from '@/components/layout/DashboardNav'

const nav = <DashboardNav isAdmin={false} />

describe('SidebarShell repliable', () => {
  it('déplié par défaut, poignée « Réduire le menu »', () => {
    const html = renderToStaticMarkup(<SidebarShell sidebar={nav}>contenu</SidebarShell>)
    expect(html).toContain('data-sidebar-collapsed="false"')
    expect(html).toContain('aria-label="Réduire le menu"')
    expect(html).toContain('aria-expanded="true"')
  })

  it('réduit depuis le cookie, poignée « Agrandir le menu »', () => {
    const html = renderToStaticMarkup(
      <SidebarShell sidebar={nav} defaultCollapsed>
        contenu
      </SidebarShell>,
    )
    expect(html).toContain('data-sidebar-collapsed="true"')
    expect(html).toContain('aria-label="Agrandir le menu"')
    expect(html).toContain('aria-expanded="false"')
  })

  it('les libellés restent dans le DOM (masqués visuellement en mode réduit)', () => {
    const html = renderToStaticMarkup(
      <SidebarShell sidebar={nav} defaultCollapsed>
        contenu
      </SidebarShell>,
    )
    expect(html).toContain('collapsed:sr-only')
    expect(html).toContain('Tableau de bord')
    expect(html).toContain('Réclamations')
  })

  it('positions logiques : le tiroir s’ancre au début de ligne (droite en arabe)', () => {
    const html = renderToStaticMarkup(<SidebarShell sidebar={nav}>contenu</SidebarShell>)
    expect(html).toContain('start-0')
    expect(html).toContain('border-e')
    expect(html).toContain('rtl:translate-x-full')
  })
})
