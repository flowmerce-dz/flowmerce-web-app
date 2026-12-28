// Pages d'intégration du tableau de bord vendeur selon l'origine du compte :
//   - compte créé par une plateforme partenaire → « Applications », jamais « Clés API » ;
//   - compte classique (clés API) → « Clés API », et « Applications » seulement s'il a
//     relié une plateforme (pour pouvoir la déconnecter).

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUserFind = vi.fn()
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: (...args: unknown[]) => mockUserFind(...args) } } }))

import { isPartnerAccount, vendorIntegration } from '@/lib/vendor-integration'

const user = (overrides: Record<string, unknown> = {}) => ({
  role: 'VENDOR',
  createdViaPartnerAppId: null,
  vendor: { _count: { partnerLinks: 0 } },
  ...overrides,
})

beforeEach(() => vi.clearAllMocks())

describe('vendorIntegration', () => {
  it('compte créé par une plateforme partenaire : Applications, pas de Clés API', async () => {
    mockUserFind.mockResolvedValue(user({ createdViaPartnerAppId: 'app-1', vendor: { _count: { partnerLinks: 1 } } }))
    expect(await vendorIntegration('u1')).toEqual({ apiKeys: false, applications: true })
  })

  it('le reste même après révocation de toutes ses liaisons', async () => {
    mockUserFind.mockResolvedValue(user({ createdViaPartnerAppId: 'app-1' }))
    expect(await vendorIntegration('u1')).toEqual({ apiKeys: false, applications: true })
  })

  it('compte classique (clés API) : Clés API, pas d’Applications', async () => {
    mockUserFind.mockResolvedValue(user())
    expect(await vendorIntegration('u1')).toEqual({ apiKeys: true, applications: false })
    // Une liaison jamais activée (consentement sans échange du code) ne compte pas.
    expect(mockUserFind.mock.calls[0][0].select.vendor.select._count.select.partnerLinks)
      .toEqual({ where: { NOT: { status: 'REVOKED', revokedAt: null } } })
  })

  it('compte classique qui a relié une plateforme : les deux, pour pouvoir la déconnecter', async () => {
    mockUserFind.mockResolvedValue(user({ vendor: { _count: { partnerLinks: 1 } } }))
    expect(await vendorIntegration('u1')).toEqual({ apiKeys: true, applications: true })
  })

  it('administrateur : tout reste visible', async () => {
    mockUserFind.mockResolvedValue(user({ role: 'ADMIN', vendor: null }))
    expect(await vendorIntegration('u1')).toEqual({ apiKeys: true, applications: true })
  })

  it('compte introuvable : rien', async () => {
    mockUserFind.mockResolvedValue(null)
    expect(await vendorIntegration('u1')).toEqual({ apiKeys: false, applications: false })
  })
})

describe('isPartnerAccount', () => {
  it('vrai seulement pour un compte créé par une plateforme', async () => {
    mockUserFind.mockResolvedValueOnce({ createdViaPartnerAppId: 'app-1' }).mockResolvedValueOnce({ createdViaPartnerAppId: null })
    expect(await isPartnerAccount('u1')).toBe(true)
    expect(await isPartnerAccount('u2')).toBe(false)
  })
})
