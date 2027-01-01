// Contrôle des sessions ouvertes par une plateforme partenaire (design §8) :
// lien actif, partenaire validé, lien appartenant bien à l'utilisateur ; URL
// de sortie calculée côté serveur.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from 'next-auth'

const { mockPrisma, mockSession, mockLogError } = vi.hoisted(() => ({
  mockPrisma: {
    partnerLink: { findUnique: vi.fn() },
    partnerApp:  { findUnique: vi.fn() },
    vendor:      { findUnique: vi.fn() },
  },
  mockSession: vi.fn(),
  mockLogError: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/logger', () => ({ log: { error: mockLogError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: () => mockSession() }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ requireTermsAccepted: async () => {} }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  },
}))

import {
  PartnerSessionUnavailableError,
  assertPartnerSessionActive,
  checkPartnerSession,
  isPartnerSessionActive,
  partnerSignOutUrl,
} from '@/lib/partners/session'
import { checkVendorAccess } from '@/lib/vendorGuard'

function session(overrides: Partial<Session['user']> = {}): Session {
  return {
    expires: '2099-01-01T00:00:00.000Z',
    user: {
      id: 'user-1',
      email: 'vendeur@example.com',
      name: 'Vendeur',
      role: 'VENDOR',
      vendorId: 'vendor-1',
      vendorStatus: 'APPROVED',
      authMethod: 'partner',
      partnerAppId: 'app-1',
      partnerLinkId: 'link-1',
      ...overrides,
    },
  }
}

const passwordSession = () =>
  session({ authMethod: 'password', partnerAppId: null, partnerLinkId: null })

function activeLink(overrides: Record<string, unknown> = {}) {
  return {
    id: 'link-1',
    status: 'ACTIVE',
    partnerApp: { status: 'APPROVED' },
    vendor: { userId: 'user-1', user: { role: 'VENDOR' } },
    ...overrides,
  }
}

const ENDED = 'NEXT_REDIRECT:/connect/session-terminee'

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.partnerLink.findUnique.mockResolvedValue(activeLink())
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('assertPartnerSessionActive', () => {
  it('ne fait rien pour une session mot de passe', async () => {
    await expect(assertPartnerSessionActive(passwordSession())).resolves.toBeUndefined()
    expect(mockPrisma.partnerLink.findUnique).not.toHaveBeenCalled()
  })

  it('laisse passer une session partenaire dont le lien est actif', async () => {
    await expect(assertPartnerSessionActive(session())).resolves.toBeUndefined()
    expect(mockPrisma.partnerLink.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'link-1' } }),
    )
  })

  it('redirige si le lien est révoqué', async () => {
    mockPrisma.partnerLink.findUnique.mockResolvedValue(activeLink({ status: 'REVOKED' }))
    await expect(assertPartnerSessionActive(session())).rejects.toThrow(ENDED)
  })

  it('redirige si le partenaire est suspendu', async () => {
    mockPrisma.partnerLink.findUnique.mockResolvedValue(
      activeLink({ partnerApp: { status: 'SUSPENDED' } }),
    )
    await expect(assertPartnerSessionActive(session())).rejects.toThrow(ENDED)
  })

  it('redirige si le lien est introuvable', async () => {
    mockPrisma.partnerLink.findUnique.mockResolvedValue(null)
    await expect(assertPartnerSessionActive(session())).rejects.toThrow(ENDED)
  })

  it('redirige si la session ne porte aucun lien', async () => {
    await expect(assertPartnerSessionActive(session({ partnerLinkId: null }))).rejects.toThrow(ENDED)
  })

  it('redirige si le lien appartient au vendeur d’un autre utilisateur', async () => {
    mockPrisma.partnerLink.findUnique.mockResolvedValue(
      activeLink({ vendor: { userId: 'user-2' } }),
    )
    await expect(assertPartnerSessionActive(session())).rejects.toThrow(ENDED)
  })
})

describe('isPartnerSessionActive', () => {
  it('vrai pour un lien actif du vendeur de l’utilisateur', async () => {
    await expect(isPartnerSessionActive({ partnerLinkId: 'link-1', userId: 'user-1' })).resolves.toBe(true)
  })

  it('faux si l’utilisateur du vendeur est ADMIN (aucune session administrateur par plateforme)', async () => {
    mockPrisma.partnerLink.findUnique.mockResolvedValue(
      activeLink({ vendor: { userId: 'user-1', user: { role: 'ADMIN' } } }),
    )
    await expect(isPartnerSessionActive({ partnerLinkId: 'link-1', userId: 'user-1' })).resolves.toBe(false)
    expect(mockPrisma.partnerLink.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        vendor: { select: { userId: true, user: { select: { role: true } } } },
      }),
    }))
  })

  it('faux sans utilisateur, sans accès base', async () => {
    await expect(isPartnerSessionActive({ partnerLinkId: 'link-1', userId: undefined })).resolves.toBe(false)
    expect(mockPrisma.partnerLink.findUnique).not.toHaveBeenCalled()
  })

  it('erreur de base : faux (refus par défaut) et log partners.session_check_error', async () => {
    mockPrisma.partnerLink.findUnique.mockRejectedValue(new Error('db down'))
    await expect(isPartnerSessionActive({ partnerLinkId: 'link-1', userId: 'user-1' })).resolves.toBe(false)
    expect(mockLogError).toHaveBeenCalledWith(
      'partners.session_check_error',
      expect.objectContaining({ partnerLinkId: 'link-1' }),
    )
  })
})

describe('checkPartnerSession', () => {
  it('active / inactive / unavailable', async () => {
    await expect(checkPartnerSession({ partnerLinkId: 'link-1', userId: 'user-1' })).resolves.toBe('active')

    mockPrisma.partnerLink.findUnique.mockResolvedValue(activeLink({ status: 'REVOKED' }))
    await expect(checkPartnerSession({ partnerLinkId: 'link-1', userId: 'user-1' })).resolves.toBe('inactive')

    mockPrisma.partnerLink.findUnique.mockRejectedValue(new Error('db down'))
    await expect(checkPartnerSession({ partnerLinkId: 'link-1', userId: 'user-1' })).resolves.toBe('unavailable')
  })

  it('sans lien ni utilisateur : inactive, sans accès base', async () => {
    await expect(checkPartnerSession({ partnerLinkId: null, userId: 'user-1' })).resolves.toBe('inactive')
    expect(mockPrisma.partnerLink.findUnique).not.toHaveBeenCalled()
  })
})

describe('assertPartnerSessionActive — base indisponible', () => {
  it('refuse l’accès (erreur levée) sans annoncer une fin de session', async () => {
    mockPrisma.partnerLink.findUnique.mockRejectedValue(new Error('db down'))
    const result = assertPartnerSessionActive(session())
    await expect(result).rejects.toBeInstanceOf(PartnerSessionUnavailableError)
    await expect(assertPartnerSessionActive(session())).rejects.not.toThrow(ENDED)
  })

  it('session mot de passe : aucun accès base, même en panne', async () => {
    mockPrisma.partnerLink.findUnique.mockRejectedValue(new Error('db down'))
    await expect(assertPartnerSessionActive(passwordSession())).resolves.toBeUndefined()
    expect(mockPrisma.partnerLink.findUnique).not.toHaveBeenCalled()
  })
})

describe('partnerSignOutUrl', () => {
  it('renvoie / pour une session mot de passe', async () => {
    await expect(partnerSignOutUrl(passwordSession())).resolves.toBe('/')
    expect(mockPrisma.partnerApp.findUnique).not.toHaveBeenCalled()
  })

  it('renvoie le site https du partenaire', async () => {
    mockPrisma.partnerApp.findUnique.mockResolvedValue({ website: 'https://boutique.dz/compte' })
    await expect(partnerSignOutUrl(session())).resolves.toBe('https://boutique.dz/compte')
  })

  it('accepte http://localhost hors production', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    mockPrisma.partnerApp.findUnique.mockResolvedValue({ website: 'http://localhost:4000' })
    await expect(partnerSignOutUrl(session())).resolves.toBe('http://localhost:4000')
  })

  it('refuse http://localhost en production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    mockPrisma.partnerApp.findUnique.mockResolvedValue({ website: 'http://localhost:4000' })
    await expect(partnerSignOutUrl(session())).resolves.toBe('/')
  })

  it('refuse un site http public', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    mockPrisma.partnerApp.findUnique.mockResolvedValue({ website: 'http://boutique.dz' })
    await expect(partnerSignOutUrl(session())).resolves.toBe('/')
  })

  it('renvoie / pour une URL invalide', async () => {
    mockPrisma.partnerApp.findUnique.mockResolvedValue({ website: 'pas une url' })
    await expect(partnerSignOutUrl(session())).resolves.toBe('/')
  })

  it('renvoie / sans site', async () => {
    mockPrisma.partnerApp.findUnique.mockResolvedValue({ website: null })
    await expect(partnerSignOutUrl(session())).resolves.toBe('/')
  })

  it('renvoie / si la lecture échoue, sans lever', async () => {
    mockPrisma.partnerApp.findUnique.mockRejectedValue(new Error('db down'))
    await expect(partnerSignOutUrl(session())).resolves.toBe('/')
  })
})

describe('checkVendorAccess', () => {
  it('garde l’accès complet d’un ADMIN avec profil vendeur, quel que soit le statut', async () => {
    mockSession.mockResolvedValue(session({
      role: 'ADMIN', authMethod: 'password', partnerAppId: null, partnerLinkId: null,
    }))
    mockPrisma.vendor.findUnique.mockResolvedValue({ status: 'PENDING', rejectionReason: null })
    await expect(checkVendorAccess()).resolves.toBeUndefined()
  })

  it('redirige une session partenaire révoquée avant de lire le vendeur', async () => {
    mockSession.mockResolvedValue(session())
    mockPrisma.partnerLink.findUnique.mockResolvedValue(activeLink({ status: 'REVOKED' }))
    await expect(checkVendorAccess()).rejects.toThrow(ENDED)
    expect(mockPrisma.vendor.findUnique).not.toHaveBeenCalled()
  })

  it('laisse passer une session partenaire active d’un vendeur validé', async () => {
    mockSession.mockResolvedValue(session())
    mockPrisma.vendor.findUnique.mockResolvedValue({ status: 'APPROVED', rejectionReason: null })
    await expect(checkVendorAccess()).resolves.toBeUndefined()
  })

  it.each([
    ['en attente', { status: 'PENDING', rejectionReason: null }],
    ['documents demandés', { status: 'DOCUMENTS_REQUESTED', rejectionReason: null }],
    ['suspendu', { status: 'REJECTED', rejectionReason: '[SUSPENDU] impayé' }],
  ])('vendeur %s : renvoyé vers /dashboard, sauf avec allowBlocked (page Applications)', async (_label, vendor) => {
    mockSession.mockResolvedValue(session())
    mockPrisma.vendor.findUnique.mockResolvedValue(vendor)
    await expect(checkVendorAccess()).rejects.toThrow('NEXT_REDIRECT:/dashboard')
    await expect(checkVendorAccess({ allowBlocked: true })).resolves.toBeUndefined()
  })

  it('allowBlocked ne dispense ni de session, ni d’une session partenaire encore valable', async () => {
    mockSession.mockResolvedValue(null)
    await expect(checkVendorAccess({ allowBlocked: true })).rejects.toThrow('NEXT_REDIRECT:/auth/login')
    mockSession.mockResolvedValue(session())
    mockPrisma.partnerLink.findUnique.mockResolvedValue(activeLink({ status: 'REVOKED' }))
    await expect(checkVendorAccess({ allowBlocked: true })).rejects.toThrow(ENDED)
  })
})
