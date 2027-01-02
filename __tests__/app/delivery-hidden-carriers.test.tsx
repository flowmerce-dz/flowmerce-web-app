// Transporteurs masqués du catalogue (`available: false`) : MDM Express et
// Zimou Express. Plus proposés, connexion refusée par le serveur ; un marchand
// encore connecté garde sa ligne, avec « Déconnecter » pour seule action.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const m = vi.hoisted(() => ({
  getSessionServer: vi.fn(),
  vendorFindUnique: vi.fn(),
  list:             vi.fn(),
  connect:          vi.fn(),
  remove:           vi.fn(),
  revalidatePath:   vi.fn(),
}))

vi.mock('@/lib/vendorGuard', () => ({ checkVendorAccess: vi.fn() }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: m.getSessionServer }))
vi.mock('@/lib/prisma', () => ({ prisma: { vendor: { findUnique: m.vendorFindUnique } } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/delivery/integrations', () => ({
  listDeliveryIntegrations:   m.list,
  connectDeliveryIntegration: m.connect,
  deleteDeliveryIntegration:  m.remove,
}))
vi.mock('@/lib/delivery/tracking-webhooks', () => ({ registerTrackingWebhook: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: m.revalidatePath }))

import DeliveryIntegrationPage from '@/app/dashboard/delivery/page'
import { connectDeliveryAction, disconnectDeliveryAction } from '@/app/dashboard/delivery/actions'
import { AVAILABLE_DELIVERY_PROVIDER_KEYS, DELIVERY_PROVIDERS } from '@/lib/delivery/providers'

const HIDDEN = ['MDM', 'ZIMOU'] as const

const integration = (provider: string, o: Record<string, unknown> = {}) => ({
  provider, accountName: 'Ma Boutique', fields: [{ label: 'Clé API', value: '••••WXYZ' }],
  verifiedAt: '2026-12-20T10:00:00.000Z', unreadable: false, needsReconnect: false, tracking: 'unsupported', ...o,
})

/** Lignes de la page, par nom de transporteur. */
async function rows(): Promise<Map<string, string>> {
  const html = renderToStaticMarkup(await DeliveryIntegrationPage())
  return new Map(html.split('<li>').slice(1).map((li) => [li.match(/<h2[^>]*>([^<]+)<\/h2>/)![1], li]))
}
const buttons = (li: string) =>
  [...li.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((b) => b[1].replace(/<[^>]+>/g, '').trim())

beforeEach(() => {
  vi.clearAllMocks()
  m.getSessionServer.mockResolvedValue({ user: { id: 'u1' } })
  m.vendorFindUnique.mockResolvedValue({ id: 'v1' })
  m.list.mockResolvedValue([])
  m.connect.mockResolvedValue({ ok: true })
})

describe('page Livraison', () => {
  it('aucune connexion : MDM et Zimou absents, les autres proposés dans l’ordre du catalogue', async () => {
    const page = await rows()
    expect([...page.keys()]).toEqual(AVAILABLE_DELIVERY_PROVIDER_KEYS.map((p) => DELIVERY_PROVIDERS[p].label))
    expect([...page.keys()]).toEqual(['ZR Express', 'Yalidine', 'Guepex', 'Livraison Ecotrack', 'NOEST Express', 'E-com Delivery', 'Maystro Delivery'])
    for (const li of page.values()) expect(buttons(li)).toEqual(['Connecter'])
  })

  it.each(HIDDEN)('%s encore connecté : ligne gardée, « Déconnecter » seulement', async (provider) => {
    m.list.mockResolvedValue([integration(provider)])
    const page = await rows()
    expect(page.size).toBe(8)
    const li = page.get(DELIVERY_PROVIDERS[provider].label)!
    expect(buttons(li)).toEqual(['Déconnecter'])
    expect(li).toContain('Connecté')
    expect(li).toContain('Ma Boutique')
    expect(li).toContain('Vos colis restent suivis')
  })

  it.each([
    ['clé refusée', { needsReconnect: true, verifiedAt: null }],
    ['identifiants illisibles', { unreadable: true, fields: [] }],
  ])('masqué et connecté, %s : aucune invitation à se reconnecter', async (_, state) => {
    m.list.mockResolvedValue([integration('MDM', state)])
    const li = (await rows()).get('MDM Express')!
    expect(buttons(li)).toEqual(['Déconnecter'])
    expect(li).toContain('Accès refusé')
    expect(li).not.toMatch(/Modifier|econnectez MDM|À reconnecter|restent suivis/)
  })

  it('transporteur disponible connecté : inchangé', async () => {
    m.list.mockResolvedValue([integration('NOEST', { needsReconnect: true, verifiedAt: null })])
    const li = (await rows()).get('NOEST Express')!
    expect(buttons(li)).toEqual(['Modifier', 'Déconnecter'])
    expect(li).toContain('À reconnecter')
    expect(li).toContain('Reconnectez NOEST Express : la clé API')
    expect(li).toContain('Saisissez une nouvelle clé avec « Modifier ».')
  })
})

describe('actions serveur', () => {
  it.each(HIDDEN)('%s : connexion refusée, rien n’est vérifié ni enregistré', async (provider) => {
    expect(await connectDeliveryAction(provider, new FormData())).toMatchObject({ ok: false })
    expect(m.connect).not.toHaveBeenCalled()
  })

  it('transporteur disponible : connexion acceptée', async () => {
    expect(await connectDeliveryAction('YALIDINE', new FormData())).toEqual({ ok: true })
    expect(m.connect).toHaveBeenCalledWith('v1', 'YALIDINE', {})
  })

  it.each(HIDDEN)('%s : déconnexion toujours possible', async (provider) => {
    expect(await disconnectDeliveryAction(provider)).toEqual({ ok: true })
    expect(m.remove).toHaveBeenCalledWith('v1', provider)
    expect(m.revalidatePath).toHaveBeenCalledWith('/dashboard/delivery')
  })
})
