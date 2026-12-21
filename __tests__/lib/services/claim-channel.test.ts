// Canal d'arrivée d'une réclamation (panneau super-admin) : déduit de la clé
// API de la réclamation, sans colonne dédiée.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockFindMany = vi.fn()
vi.mock('@/lib/prisma', () => ({ prisma: { apiKey: { findMany: (...a: unknown[]) => mockFindMany(...a) } } }))

import { CHANNEL_API, CHANNEL_UNKNOWN, claimChannel, loadClaimChannels } from '@/lib/services/claim-channel'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('claimChannel', () => {
  it('clé de partenaire : nom du partenaire, tel quel', () => {
    expect(claimChannel({ partnerAppId: 'pa_1', partnerApp: { name: 'YouCan' } })).toBe('YouCan')
    expect(claimChannel({ partnerAppId: 'pa_2', partnerApp: { name: 'Shopify Plus' } })).toBe('Shopify Plus')
  })

  it('clé API ordinaire du vendeur : « API »', () => {
    expect(claimChannel({ partnerAppId: null, partnerApp: null })).toBe(CHANNEL_API)
    expect(CHANNEL_API).toBe('API')
  })

  it('sans clé (absente ou introuvable) : « Inconnu »', () => {
    expect(claimChannel(null)).toBe(CHANNEL_UNKNOWN)
    expect(claimChannel(undefined)).toBe(CHANNEL_UNKNOWN)
    expect(CHANNEL_UNKNOWN).toBe('Inconnu')
  })

  it('clé de partenaire dont l’application ne se lit plus : « Inconnu », jamais « API »', () => {
    expect(claimChannel({ partnerAppId: 'pa_1', partnerApp: null })).toBe(CHANNEL_UNKNOWN)
    expect(claimChannel({ partnerAppId: 'pa_1', partnerApp: { name: '   ' } })).toBe(CHANNEL_UNKNOWN)
  })
})

describe('loadClaimChannels', () => {
  it('une seule lecture groupée des clés, sans doublon ni clé absente', async () => {
    mockFindMany.mockResolvedValue([
      { id: 'k_youcan', partnerAppId: 'pa_yc', partnerApp: { name: 'YouCan' } },
      { id: 'k_api',    partnerAppId: null,    partnerApp: null },
    ])

    const channels = await loadClaimChannels([
      { id: 'c1', apiKeyId: 'k_youcan' },
      { id: 'c2', apiKeyId: 'k_youcan' },
      { id: 'c3', apiKeyId: 'k_api' },
      { id: 'c4', apiKeyId: null },
      { id: 'c5', apiKeyId: 'k_supprimee' },
    ])

    expect(mockFindMany).toHaveBeenCalledTimes(1)
    const args = mockFindMany.mock.calls[0][0]
    expect(args.where).toEqual({ id: { in: ['k_youcan', 'k_api', 'k_supprimee'] } })
    // L'état de la clé n'est pas filtré : une clé désactivée reste lue.
    expect(args.where).not.toHaveProperty('isActive')

    expect(Object.fromEntries(channels)).toEqual({
      c1: 'YouCan', c2: 'YouCan', c3: 'API', c4: 'Inconnu', c5: 'Inconnu',
    })
  })

  it('clé de partenaire désactivée (reconnexion, révocation) : toujours le partenaire', async () => {
    mockFindMany.mockResolvedValue([
      // `isActive` n'est même pas sélectionné : il ne peut rien changer.
      { id: 'k_old', partnerAppId: 'pa_yc', partnerApp: { name: 'YouCan' }, isActive: false },
    ])
    const channels = await loadClaimChannels([{ id: 'c1', apiKeyId: 'k_old' }])
    expect(channels.get('c1')).toBe('YouCan')
    expect(mockFindMany.mock.calls[0][0].select).not.toHaveProperty('isActive')
  })

  it('aucune clé à lire : pas de requête', async () => {
    const channels = await loadClaimChannels([{ id: 'c1', apiKeyId: null }])
    expect(mockFindMany).not.toHaveBeenCalled()
    expect(channels.get('c1')).toBe('Inconnu')
    expect((await loadClaimChannels([])).size).toBe(0)
  })
})
