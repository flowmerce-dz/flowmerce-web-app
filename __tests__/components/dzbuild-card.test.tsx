// Carte DZBuild : états de la connexion et du lien dans le menu.

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }))

import { DzbuildCard } from '@/components/integrations/DzbuildCard'
import { dzbuildMessage } from '@/lib/dzbuild/outcomes'

const CONNECT = '/api/integrations/dzbuild/connect'
const LINK    = 'https://www.example.dz/r/ma-boutique'
const shop = {
  id: 'c1', storeId: 's1', storeName: 'Ma Boutique', active: true, connectedAt: '2026-12-22T10:00:00.000Z',
  needsReconnect: false, menuLinkAddedAt: null as string | null,
}
const render = (props: Partial<Parameters<typeof DzbuildCard>[0]> = {}) =>
  renderToStaticMarkup(
    <DzbuildCard available connections={[]} returnLink={{ status: 'ready', url: LINK }} message={null} {...props} />,
  )
const addButton = (html: string) => /<button[^>]*aria-label="Ajouter le lien au menu de Ma Boutique"[^>]*>/.exec(html)?.[0]

describe('DzbuildCard', () => {
  it('variables manquantes : indisponible, sans bouton Connecter', () => {
    const html = render({ available: false })
    expect(html).toContain('Indisponible')
    expect(html).not.toContain(CONNECT)
  })

  it('variables manquantes : une boutique liée reste déconnectable', () => {
    expect(render({ available: false, connections: [shop] })).toContain('Déconnecter Ma Boutique')
  })

  it('avant la connexion : l’usage de l’autorisation est expliqué', () => {
    expect(render()).toContain('sert seulement à')
  })

  it('boutique liée : nom, déconnexion et rappel de désinstallation', () => {
    const html = render({ connections: [shop, { ...shop, id: 'c2', storeName: 'Ancienne', active: false }] })
    expect(html).toContain('Ma Boutique')
    expect(html).toContain('désinstallez-la aussi')
    expect(html).not.toContain('Déconnecter Ancienne')
  })

  it('lien non ajouté : bouton Ajouter et lien à copier', () => {
    const html = render({ connections: [shop] })
    expect(html).toContain('Non ajouté')
    expect(addButton(html)).not.toMatch(/ disabled=/)
    expect(html).toContain(`value="${LINK}"`)
  })

  it('lien ajouté : bouton Retirer', () => {
    const html = render({ connections: [{ ...shop, menuLinkAddedAt: '2026-12-22T10:00:00.000Z' }] })
    expect(html).toContain('Ajouté le 22/12/2026')
    expect(html).toContain('Retirer le lien du menu de Ma Boutique')
    expect(addButton(html)).toBeUndefined()
  })

  it('aucun transporteur pris en charge : Ajouter désactivé, lien vers les transporteurs', () => {
    const html = render({ connections: [shop], returnLink: { status: 'closed', url: LINK } })
    expect(addButton(html)).toMatch(/ disabled=/)
    expect(html).toContain('href="/dashboard/delivery"')
  })

  it('connexion sans le droit de modifier le menu : Reconnecter la boutique', () => {
    const html = render({ connections: [{ ...shop, needsReconnect: true }] })
    expect(html).toContain('Reconnecter la boutique')
    expect(addButton(html)).toBeUndefined()
  })

  it('message : seuls les codes connus sont affichés', () => {
    expect(render({ message: dzbuildMessage('denied') })).toContain('role="alert"')
    expect(dzbuildMessage('<script>')).toBeNull()
    expect(dzbuildMessage('toString')).toBeNull()
    expect(dzbuildMessage(['connected'])).toBeNull()
  })
})
