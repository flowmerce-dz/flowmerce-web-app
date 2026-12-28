// Page d'autorisation : adresse de la boutique qui recevra l'accès (plateforme publique).

import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('@/app/connect/authorize/actions', () => ({
  authorizeAction: vi.fn(), denyAction: vi.fn(), sendCodeAction: vi.fn(), verifyCodeAction: vi.fn(),
}))

import { AuthorizeForm, type ConsentView } from '@/app/connect/authorize/AuthorizeForm'

function render(kind: ConsentView['kind'], storeAddress?: string): string {
  const request = {
    id: 'req1', email: 'ahmed@exemple.com', name: 'Ahmed', phone: '0555', shopName: 'Caba Store',
    externalVendorId: 'x', expiresAt: new Date(), ...(storeAddress && { storeAddress }),
    partnerApp: { id: 'p1', name: 'WooCommerce', logoUrl: null, website: null },
  }
  const view = {
    kind, request, sessionEmail: 's@exemple.com', linked: 'none', reason: 'no-vendor', codeSent: false, verified: true,
  } as unknown as ConsentView
  return renderToStaticMarkup(<AuthorizeForm token="fmr_x" view={view} />)
}

const text = (html: string) => html.replace(/<[^>]+>/g, '')
const KINDS: ConsentView['kind'][] = ['link-session', 'session-not-linkable', 'login-required', 'email-code', 'create-account']

describe('adresse de la boutique', () => {
  it.each(KINDS)('%s : montrée en entier, avant le nom déclaré par le site', (kind) => {
    const visible = text(render(kind, 'https://boutique.dz.pirate.com:8443/un/chemin'))
    expect(visible).toContain('Adresse de la boutiquehttps://boutique.dz.pirate.com:8443/un/chemin')
    expect(visible).toContain(
      'Vérifiez cette adresse avant d’autoriser : la boutique qui s’y trouve pourra ouvrir votre compte Flowmerce. Si ce n’est pas la vôtre, cliquez sur « Refuser ».',
    )
    expect(visible.indexOf('Adresse de la boutique')).toBeLessThan(visible.indexOf('Caba Store'))
  })

  it('le domaine seul est en gras, et rien n’est tronqué', () => {
    const html = render('link-session', 'https://boutique.dz/shop')
    expect(html).toMatch(/https:\/\/<strong[^>]*>boutique\.dz<\/strong>\/shop/)
    const box = html.slice(html.indexOf('Adresse de la boutique'), html.indexOf('Vérifiez cette adresse'))
    expect(box).toContain('break-all')
    expect(html).not.toMatch(/truncate|line-clamp|text-ellipsis/)
  })

  it.each(KINDS)('%s, autre plateforme : aucun bloc', (kind) => {
    expect(render(kind)).not.toContain('Adresse de la boutique')
  })
})
