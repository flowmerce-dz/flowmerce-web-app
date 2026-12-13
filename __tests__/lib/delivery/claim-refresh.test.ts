// C8 — Ouverture d'une réclamation : un admin (lecture seule) ne déclenche
// AUCUN appel au transporteur ; le marchand propriétaire rafraîchit ses colis
// et fait vérifier ses opérations incertaines.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({
  refresh:   vi.fn(),
  reconcile: vi.fn(),
  created:   vi.fn(),
  completed: vi.fn(),
  failed:    vi.fn(),
}))

vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/delivery/parcel-polling', () => ({ refreshClaimParcels: h.refresh }))
vi.mock('@/lib/delivery/operations', () => ({ reconcileClaimOperations: h.reconcile }))
vi.mock('@/lib/services/logistics-notification', () => ({
  notifyOperationCreated:   h.created,
  notifyOperationCompleted: h.completed,
  notifyOperationFailed:    h.failed,
}))

import { refreshClaimLogistics } from '@/lib/delivery/claim-refresh'

const fetchSpy = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchSpy)
  h.refresh.mockResolvedValue({
    transitions: [
      { operationId: 'op1', type: 'EXCHANGE', from: 'IN_PROGRESS', to: 'COMPLETED' },
      { operationId: 'op2', type: 'REFUND', from: 'IN_PROGRESS', to: 'FAILED' },
    ],
  })
  h.reconcile.mockResolvedValue(['op3'])
})
afterEach(() => vi.unstubAllGlobals())

describe('refreshClaimLogistics', () => {
  it('admin : aucun appel transporteur, aucune écriture, aucune notification', async () => {
    const deferred: (() => Promise<void>)[] = []
    await refreshClaimLogistics('clm1', { isAdmin: true, vendorId: null }, (t) => deferred.push(t))
    // Même avec un vendorId (compte admin rattaché à un marchand) : rien.
    await refreshClaimLogistics('clm1', { isAdmin: true, vendorId: 'v1' }, (t) => deferred.push(t))
    expect(h.refresh).not.toHaveBeenCalled()
    expect(h.reconcile).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(deferred).toHaveLength(0)
  })

  it('marchand : colis relus, opérations incertaines vérifiées, notifications après la réponse', async () => {
    const deferred: (() => Promise<void>)[] = []
    await refreshClaimLogistics('clm1', { isAdmin: false, vendorId: 'v1' }, (t) => deferred.push(t))
    expect(h.refresh).toHaveBeenCalledWith('clm1')
    expect(h.reconcile).toHaveBeenCalledWith('v1', 'clm1')
    expect(h.created).not.toHaveBeenCalled()
    await Promise.all(deferred.map((t) => t()))
    expect(h.completed).toHaveBeenCalledWith('op1', 'EXCHANGE')
    expect(h.failed).toHaveBeenCalledWith('op2')
    expect(h.created).toHaveBeenCalledWith('op3')
  })

  it('erreur du relevé : la vérification a lieu quand même, rien ne lève', async () => {
    h.refresh.mockRejectedValue(new Error('down'))
    await expect(refreshClaimLogistics('clm1', { isAdmin: false, vendorId: 'v1' }, () => {})).resolves.toBeUndefined()
    expect(h.reconcile).toHaveBeenCalled()
  })

  it('la page de la réclamation passe par ce point unique (aucun appel direct)', async () => {
    const fs = await import('node:fs')
    const page = fs.readFileSync('app/dashboard/claims/[claimId]/page.tsx', 'utf8')
    expect(page).toContain('refreshClaimLogistics(claim.id, { isAdmin, vendorId: vendorId ?? null }, after)')
    expect(page).not.toMatch(/refreshClaimParcels\(/)
  })
})
