// Carte DZBuild : états indisponible, non connecté et connecté.

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }))

import { DzbuildCard } from '@/components/integrations/DzbuildCard'
import { dzbuildMessage } from '@/lib/dzbuild/outcomes'

const CONNECT = '/api/integrations/dzbuild/connect'
const shop = { id: 'c1', storeId: 's1', storeName: 'Ma Boutique', active: true, connectedAt: '2026-12-22T10:00:00.000Z' }
const render = (props: Partial<Parameters<typeof DzbuildCard>[0]> = {}) =>
  renderToStaticMarkup(<DzbuildCard available connections={[]} message={null} {...props} />)

describe('DzbuildCard', () => {
  it('variables manquantes : indisponible, sans bouton Connecter', () => {
    const html = render({ available: false })
    expect(html).toContain('Indisponible')
    expect(html).not.toContain(CONNECT)
  })

  it('variables manquantes : une boutique liée reste déconnectable', () => {
    expect(render({ available: false, connections: [shop] })).toContain('Déconnecter Ma Boutique')
  })

  it('boutique liée : nom, déconnexion et rappel de désinstallation', () => {
    const html = render({ connections: [shop, { ...shop, id: 'c2', storeName: 'Ancienne', active: false }] })
    expect(html).toContain('Ma Boutique')
    expect(html).toContain('désinstallez-la aussi')
    expect(html).not.toContain('Déconnecter Ancienne')
  })

  it('message : seuls les codes connus sont affichés', () => {
    expect(render({ message: dzbuildMessage('denied') })).toContain('role="alert"')
    expect(dzbuildMessage('<script>')).toBeNull()
    expect(dzbuildMessage('toString')).toBeNull()
    expect(dzbuildMessage(['connected'])).toBeNull()
  })
})
