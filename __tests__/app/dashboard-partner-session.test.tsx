// Tableau de bord et session partenaire (design §8) : contrôle du lien sur la
// mise en page et la page d'accueil, URL de sortie transmise seulement si
// elle diffère de la sortie habituelle.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement, ReactNode } from 'react'

const h = vi.hoisted(() => ({
  session:      vi.fn(),
  assertActive: vi.fn(),
  signOutUrl:   vi.fn(),
  vendorFind:   vi.fn(),
}))

vi.mock('@/lib/getSession', () => ({ getSessionServer: () => h.session() }))
vi.mock('@/lib/partners/session', () => ({
  assertPartnerSessionActive: (...a: unknown[]) => h.assertActive(...a),
  partnerSignOutUrl:          (...a: unknown[]) => h.signOutUrl(...a),
}))
vi.mock('@/lib/prisma', () => ({ prisma: { vendor: { findUnique: h.vendorFind } } }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ requireTermsAccepted: async () => {} }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  },
}))
vi.mock('next-auth/react', () => ({ SessionProvider: (p: { children: ReactNode }) => p.children }))
vi.mock('@/components/layout/SignOutButton', () => ({ SignOutButton: () => null }))
vi.mock('@/components/layout/DashboardNav', () => ({ DashboardNav: () => null }))
vi.mock('@/lib/vendor-integration', () => ({ vendorIntegration: async () => ({ apiKeys: false, applications: true }) }))
vi.mock('@/components/layout/SidebarShell', () => ({ SidebarShell: () => null }))

import DashboardLayout from '@/app/dashboard/layout'
import DashboardPage from '@/app/dashboard/page'
import { SignOutButton } from '@/components/layout/SignOutButton'
import { SidebarAccount } from '@/components/layout/SidebarChrome'
import { VendorSidebar } from '@/components/layout/VendorSidebar'

const session = { user: { id: 'user-1', role: 'VENDOR', name: 'Vendeur', email: 'v@example.com', authMethod: 'partner' } }

/** Cherche l'élément SignOutButton dans l'arbre rendu par la mise en page, à travers la sidebar vendeur. */
function findSignOutButton(node: unknown): ReactElement<{ afterSignOutUrl?: string }> | null {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSignOutButton(child)
      if (found) return found
    }
    return null
  }
  const el = node as ReactElement<Record<string, unknown>>
  if (el.type === SignOutButton) return el as ReactElement<{ afterSignOutUrl?: string }>
  if (el.type === VendorSidebar || el.type === SidebarAccount) {
    return findSignOutButton((el.type as (p: unknown) => ReactNode)(el.props))
  }
  const props = el.props ?? {}
  return findSignOutButton(props.sidebar) ?? findSignOutButton(props.children)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.session.mockResolvedValue(session)
  h.assertActive.mockResolvedValue(undefined)
  h.signOutUrl.mockResolvedValue('/')
})

describe('app/dashboard/layout', () => {
  it('contrôle la session partenaire', async () => {
    await DashboardLayout({ children: null })
    expect(h.assertActive).toHaveBeenCalledWith(session)
  })

  it('arrête le rendu si la session partenaire a pris fin', async () => {
    h.assertActive.mockRejectedValue(new Error('NEXT_REDIRECT:/connect/session-terminee'))
    await expect(DashboardLayout({ children: null })).rejects.toThrow('/connect/session-terminee')
    expect(h.signOutUrl).not.toHaveBeenCalled()
  })

  it('ne transmet pas afterSignOutUrl pour la sortie habituelle « / »', async () => {
    const tree = await DashboardLayout({ children: null })
    const button = findSignOutButton(tree)
    expect(button).not.toBeNull()
    expect(button!.props.afterSignOutUrl).toBeUndefined()
  })

  it('transmet le site du partenaire comme URL de sortie', async () => {
    h.signOutUrl.mockResolvedValue('https://boutique.dz')
    const button = findSignOutButton(await DashboardLayout({ children: null }))
    expect(button!.props.afterSignOutUrl).toBe('https://boutique.dz')
  })
})

describe('app/dashboard/page', () => {
  it('redirige une session partenaire terminée avant toute lecture du vendeur', async () => {
    h.assertActive.mockRejectedValue(new Error('NEXT_REDIRECT:/connect/session-terminee'))
    await expect(DashboardPage()).rejects.toThrow('/connect/session-terminee')
    expect(h.assertActive).toHaveBeenCalledWith(session)
    expect(h.vendorFind).not.toHaveBeenCalled()
  })
})
