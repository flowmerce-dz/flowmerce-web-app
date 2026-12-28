// « Couper la liaison » d'une boutique associée frauduleusement, depuis l'admin.
//
// Plateforme publique (extension WooCommerce) seulement : personne d'autre que Flowmerce
// ne peut libérer la boutique. YouCan et Shopify gardent la page actuelle.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const RELAY = 'https://www.flowmerce-dz.com/connect/retour-boutique'
const CALLBACK = 'https://youcan.flowmerce-dz.com/flowmerce/callback'

const m = vi.hoisted(() => ({
  getSessionServer: vi.fn(),
  prisma: {
    user:        { findUnique: vi.fn() },
    partnerApp:  { findUnique: vi.fn() },
    partnerLink: { findFirst: vi.fn() },
  },
  revokeLink:     vi.fn(),
  revalidatePath: vi.fn(),
  headers:        vi.fn(),
  logError:       vi.fn(),
}))

vi.mock('@/lib/getSession', () => ({ getSessionServer: m.getSessionServer }))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/partners/links', () => ({ ACTIVATED_LINK: {}, revokeLink: m.revokeLink }))
vi.mock('@/lib/partners/portal', () => ({ invitePartner: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { error: m.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('next/cache', () => ({ revalidatePath: m.revalidatePath }))
vi.mock('next/headers', () => ({ headers: m.headers }))

import AdminPartnerDetailPage from '@/app/admin/partenaires/[id]/page'
import { cutLinkAction } from '@/app/admin/partenaires/actions'

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://www.flowmerce-dz.com')
  m.getSessionServer.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } })
  m.prisma.user.findUnique.mockResolvedValue({ role: 'ADMIN' })
  m.prisma.partnerLink.findFirst.mockResolvedValue({ partnerApp: { redirectUris: [RELAY] } })
  m.revokeLink.mockResolvedValue({ revoked: true })
  m.headers.mockResolvedValue(new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }))
})

describe('cutLinkAction', () => {
  it('liaison de cette plateforme publique : coupée au nom de l’admin, page à jour', async () => {
    expect(await cutLinkAction('app-1', 'l1')).toEqual({ success: true })
    expect(m.prisma.partnerLink.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'l1', partnerAppId: 'app-1' } }),
    )
    expect(m.revokeLink).toHaveBeenCalledWith('l1', { type: 'ADMIN', id: 'admin-1' }, '1.2.3.4')
    expect(m.revalidatePath).toHaveBeenCalledWith('/admin/partenaires/app-1')
  })

  it('rôle relu en base : un ancien admin n’a plus le droit, rien n’est coupé', async () => {
    m.prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' })
    expect(await cutLinkAction('app-1', 'l1')).toEqual({ error: 'Accès refusé.' })
    expect(m.revokeLink).not.toHaveBeenCalled()
  })

  it.each([
    ['liaison d’une autre plateforme, ou inconnue', null],
    ['plateforme avec son propre serveur (YouCan, Shopify)', { partnerApp: { redirectUris: [CALLBACK] } }],
  ])('%s : rien n’est coupé', async (_label, link) => {
    m.prisma.partnerLink.findFirst.mockResolvedValue(link)
    expect(await cutLinkAction('app-1', 'l1')).toEqual({ error: 'Liaison introuvable.' })
    expect(m.revokeLink).not.toHaveBeenCalled()
  })

  it('panne : message générique, sans détail dans le journal', async () => {
    m.revokeLink.mockRejectedValue(new Error('db down secret'))
    expect(await cutLinkAction('app-1', 'l1')).toEqual({ error: "L'opération a échoué. Réessayez." })
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain('secret')
  })
})

describe('page d’une plateforme : « Couper la liaison »', () => {
  const link = (id: string, status: string, companyName: string, externalVendorId: string) => ({
    id, status, externalVendorId, linkedAt: new Date('2026-12-23'), lastUsedAt: null, vendor: { companyName },
  })

  async function render(redirectUris: string[]) {
    m.prisma.partnerApp.findUnique.mockResolvedValue({
      id: 'app-1', name: 'Plateforme', logoUrl: null, website: null, contactEmail: 'contact@plateforme.dz',
      clientId: 'fmc_x', redirectUris, status: 'APPROVED', createdAt: new Date('2026-12-23'), secretSetAt: null,
      account: null,
      links: [
        link('l1', 'ACTIVE', 'Boutique active', 'active.dz/~ali~AAAAAAAAAAAAAAAAAAAAAA'),
        link('l2', 'REVOKED', 'Boutique coupée', 'coupee.dz~BBBBBBBBBBBBBBBBBBBBBB'),
      ],
    })
    return renderToStaticMarkup(await AdminPartnerDetailPage({ params: Promise.resolve({ id: 'app-1' }) }))
  }

  it('plateforme publique : un bouton, sur la seule liaison active, avec l’adresse entière', async () => {
    const html = await render([RELAY])
    expect(html.match(/aria-label="Couper la liaison[^"]*"/g)).toEqual([
      'aria-label="Couper la liaison de Boutique active (https://active.dz/~ali)"',
    ])
    expect(html).toContain('Action</th>')
  })

  it.each([
    ['avec son propre serveur', [CALLBACK]],
    ['page relais ajoutée à une autre adresse', [CALLBACK, RELAY]],
  ])('plateforme %s : page inchangée', async (_label, redirectUris) => {
    const html = await render(redirectUris)
    expect(html).toContain('Boutique active')
    expect(html).not.toContain('Couper la liaison')
    expect(html).not.toContain('Action</th>')
  })
})
