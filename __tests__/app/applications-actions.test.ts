import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({
  checkVendorAccess: vi.fn(),
  getSessionServer: vi.fn(),
  vendorFindUnique: vi.fn(),
  linkFindFirst: vi.fn(),
  revokeLink: vi.fn(),
  revalidatePath: vi.fn(),
  headers: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('@/lib/vendorGuard', () => ({ checkVendorAccess: m.checkVendorAccess }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: m.getSessionServer }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    vendor: { findUnique: m.vendorFindUnique },
    partnerLink: { findFirst: m.linkFindFirst },
  },
}))
vi.mock('@/lib/partners/links', () => ({ revokeLink: m.revokeLink }))
vi.mock('next/cache', () => ({ revalidatePath: m.revalidatePath }))
vi.mock('next/headers', () => ({ headers: m.headers }))
vi.mock('@/lib/logger', () => ({ log: { error: m.logError, warn: vi.fn(), info: vi.fn() } }))

import { disconnectAction } from '@/app/dashboard/applications/actions'

beforeEach(() => {
  vi.clearAllMocks()
  m.checkVendorAccess.mockResolvedValue(undefined)
  m.getSessionServer.mockResolvedValue({ user: { id: 'u1' } })
  m.vendorFindUnique.mockResolvedValue({ id: 'v1' })
  m.linkFindFirst.mockResolvedValue({ id: 'l1' })
  m.revokeLink.mockResolvedValue({ revoked: true })
  m.headers.mockResolvedValue(new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }))
})

describe('disconnectAction', () => {
  it('son propre lien : révoqué avec l’acteur VENDOR, page revalidée', async () => {
    expect(await disconnectAction('l1')).toEqual({ ok: true })
    expect(m.linkFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'l1', vendorId: 'v1' } }),
    )
    expect(m.revokeLink).toHaveBeenCalledWith('l1', { type: 'VENDOR', id: 'u1' }, '1.2.3.4')
    expect(m.revalidatePath).toHaveBeenCalledWith('/dashboard/applications')
    // Vendeur en attente ou suspendu : retirer un accès reste possible.
    expect(m.checkVendorAccess).toHaveBeenCalledWith({ allowBlocked: true })
  })

  it('lien d’un autre vendeur : erreur, rien révoqué', async () => {
    m.linkFindFirst.mockResolvedValue(null)
    expect(await disconnectAction('autre')).toEqual({ error: 'Application introuvable.' })
    expect(m.revokeLink).not.toHaveBeenCalled()
    expect(m.revalidatePath).not.toHaveBeenCalled()
  })

  it('sans session : non autorisé', async () => {
    m.getSessionServer.mockResolvedValue(null)
    expect(await disconnectAction('l1')).toEqual({ error: 'Non autorisé.' })
    expect(m.revokeLink).not.toHaveBeenCalled()
  })

  it('erreur du service : message générique, identifiants seuls journalisés', async () => {
    m.revokeLink.mockRejectedValue(new Error('db down secret'))
    expect(await disconnectAction('l1')).toEqual({
      error: 'Service temporairement indisponible. Réessayez.',
    })
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain('secret')
  })
})
