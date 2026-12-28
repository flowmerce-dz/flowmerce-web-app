// Canal d'arrivée d'une réclamation (panneau super-admin) : déduit de la clé
// API de la réclamation, sans colonne dédiée. Clé stable pour le filtre,
// libellé pour l'affichage.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockFindMany = vi.fn()
vi.mock('@/lib/prisma', () => ({ prisma: { apiKey: { findMany: (...a: unknown[]) => mockFindMany(...a) } } }))

import {
  CHANNEL_API,
  CHANNEL_UNKNOWN,
  UNNAMED_PARTNER_LABEL,
  claimChannel,
  loadClaimChannels,
} from '@/lib/services/claim-channel'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('claimChannel', () => {
  it('clé de partenaire : clé partner:<id>, libellé = nom du partenaire, tel quel', () => {
    expect(claimChannel({ partnerAppId: 'pa_1', partnerApp: { name: 'YouCan' } }))
      .toEqual({ key: 'partner:pa_1', label: 'YouCan' })
    expect(claimChannel({ partnerAppId: 'pa_2', partnerApp: { name: 'Shopify Plus' } }))
      .toEqual({ key: 'partner:pa_2', label: 'Shopify Plus' })
  })

  it('clé API ordinaire du vendeur : api / « API »', () => {
    expect(claimChannel({ partnerAppId: null, partnerApp: null })).toEqual({ key: 'api', label: 'API' })
    expect(CHANNEL_API).toEqual({ key: 'api', label: 'API' })
  })

  it('sans clé (absente ou introuvable) : unknown / « Inconnu »', () => {
    expect(claimChannel(null)).toEqual({ key: 'unknown', label: 'Inconnu' })
    expect(claimChannel(undefined)).toEqual(CHANNEL_UNKNOWN)
  })

  it('partenaire appelé « API » ou « Inconnu » : clé distincte des canaux spéciaux', () => {
    const api = claimChannel({ partnerAppId: 'pa_api', partnerApp: { name: 'API' } })
    const unknown = claimChannel({ partnerAppId: 'pa_inc', partnerApp: { name: 'Inconnu' } })
    expect(api).toEqual({ key: 'partner:pa_api', label: 'API' })
    expect(api.key).not.toBe(CHANNEL_API.key)
    expect(unknown.key).not.toBe(CHANNEL_UNKNOWN.key)
  })

  it('deux partenaires homonymes : deux clés distinctes', () => {
    const a = claimChannel({ partnerAppId: 'pa_a', partnerApp: { name: 'YouCan' } })
    const b = claimChannel({ partnerAppId: 'pa_b', partnerApp: { name: 'YouCan' } })
    expect(a.label).toBe(b.label)
    expect(a.key).not.toBe(b.key)
  })

  it('partenaire au nom vide : sa clé, libellé de repli', () => {
    expect(claimChannel({ partnerAppId: 'pa_1', partnerApp: { name: '   ' } }))
      .toEqual({ key: 'partner:pa_1', label: UNNAMED_PARTNER_LABEL })
  })

  it('clé de partenaire dont l’application ne se lit plus : « Inconnu », jamais « API »', () => {
    expect(claimChannel({ partnerAppId: 'pa_1', partnerApp: null })).toEqual(CHANNEL_UNKNOWN)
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

    expect(Object.fromEntries([...channels].map(([id, c]) => [id, c.key]))).toEqual({
      c1: 'partner:pa_yc', c2: 'partner:pa_yc', c3: 'api', c4: 'unknown', c5: 'unknown',
    })
    expect(channels.get('c1')!.label).toBe('YouCan')
  })

  it('clé de partenaire désactivée (reconnexion, révocation) : toujours le partenaire', async () => {
    mockFindMany.mockResolvedValue([
      // `isActive` n'est même pas sélectionné : il ne peut rien changer.
      { id: 'k_old', partnerAppId: 'pa_yc', partnerApp: { name: 'YouCan' }, isActive: false },
    ])
    const channels = await loadClaimChannels([{ id: 'c1', apiKeyId: 'k_old' }])
    expect(channels.get('c1')).toEqual({ key: 'partner:pa_yc', label: 'YouCan' })
    expect(mockFindMany.mock.calls[0][0].select).not.toHaveProperty('isActive')
  })

  it('aucune clé à lire : pas de requête', async () => {
    const channels = await loadClaimChannels([{ id: 'c1', apiKeyId: null }])
    expect(mockFindMany).not.toHaveBeenCalled()
    expect(channels.get('c1')).toEqual(CHANNEL_UNKNOWN)
    expect((await loadClaimChannels([])).size).toBe(0)
  })
})
