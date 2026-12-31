import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockPrisma = vi.hoisted(() => ({
  $queryRaw:     vi.fn(),
  refusalReport: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), deleteMany: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))

import { cancelRefusal, computeFraudScore, isKnownCustomer, reportRefusal } from '@/lib/fraud-score'

beforeEach(() => {
  vi.resetAllMocks()
  mockPrisma.$queryRaw.mockResolvedValue([])
})

describe('computeFraudScore', () => {
  const score = (totalClaims: number, refusalPoints: number, distinctVendors: number) =>
    computeFraudScore({ totalClaims, refusalPoints, distinctVendors })

  it.each([
    ['client sans activité',            0,   0, 0,   0],
    ['une réclamation : 5',             1,   0, 1,   5],
    ['réclamations plafonnées à 30',    7,   0, 1,  30],
    ['un refus : 10',                   0,  10, 1,  10],
    ['refus plafonnés à 40',            0,  50, 1,  40],
    ['deux boutiques : 15',             0,   0, 2,  15],
    ['boutiques plafonnées à 30',       0,   0, 5,  30],
    ['plafond d’une seule boutique',   10, 100, 1,  70],
    ['trois boutiques, 3 et 3',         3,  30, 3,  75],
    ['jamais plus de 100',             10, 100, 10, 100],
  ])('%s', (_label, claims, points, vendors, expected) => {
    expect(score(claims, points, vendors)).toBe(expected)
  })
})

describe('isKnownCustomer', () => {
  it('inconnu sans réclamation ni refus visible qui rapporte des points', () => {
    const activity = { totalClaims: 0, refusalPoints: 0, totalRefusals: 0, distinctVendors: 0 }
    expect(isKnownCustomer(activity)).toBe(false)
    expect(isKnownCustomer({ ...activity, totalClaims: 1 })).toBe(true)
    expect(isKnownCustomer({ ...activity, totalRefusals: 1 })).toBe(true)
  })
})

describe('reportRefusal', () => {
  const input = {
    vendorId: 'vendor-1', customerEmail: ' Test@Example.com ', orderId: 'CMD-1',
    claimId: 'claim-old', claimIds: ['claim-old', 'claim-new'],
    reasonCode: 'ORDER_DENIED' as const, sharingConsent: true,
  }
  /** Premier signalement, fait quand la commande n'avait qu'une réclamation. */
  const existing = {
    id: 'ref-1', vendorId: 'vendor-1', orderId: 'CMD-1', customerEmail: 'test@example.com', customerPhone: null,
    claimId: 'claim-old', claimIds: ['claim-old'], reasonCode: 'DAMAGED', sharingConsent: false,
    createdAt: new Date('2026-12-20T10:00:00.000Z'),
  }
  const where = { vendorId_orderId: { vendorId: 'vendor-1', orderId: 'CMD-1' } }

  beforeEach(() => {
    mockPrisma.refusalReport.findUnique.mockResolvedValue(null)
    mockPrisma.refusalReport.create.mockImplementation(async ({ data }) => ({ id: 'ref-1', ...data }))
  })

  it('premier signalement : un rapport portant toutes les réclamations, le motif et l’accord', async () => {
    expect((await reportRefusal(input)).alreadyReported).toBe(false)
    expect(mockPrisma.refusalReport.create).toHaveBeenCalledExactlyOnceWith({ data: {
      vendorId: 'vendor-1', orderId: 'CMD-1', customerEmail: 'test@example.com', customerPhone: null,
      claimId: 'claim-old', claimIds: ['claim-old', 'claim-new'],
      reasonCode: 'ORDER_DENIED', sharingConsent: true, createdAt: expect.any(Date),
    } })
  })

  it('motif non précisé : jamais partagé', async () => {
    await reportRefusal({ ...input, reasonCode: 'UNSPECIFIED' })
    expect(mockPrisma.refusalReport.create.mock.calls[0][0].data.sharingConsent).toBe(false)
  })

  it.each(['déjà enregistré', 'enregistré au même moment'])('rejeu, premier signalement %s : seules les réclamations changent', async (cas) => {
    if (cas === 'déjà enregistré') mockPrisma.refusalReport.findUnique.mockResolvedValue(existing)
    else mockPrisma.refusalReport.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    mockPrisma.refusalReport.findUniqueOrThrow.mockResolvedValue(existing)

    const res = await reportRefusal(input)
    expect(res).toMatchObject({ alreadyReported: true, reportedAt: existing.createdAt })
    expect(mockPrisma.refusalReport.update).toHaveBeenCalledExactlyOnceWith({
      where, data: { claimId: 'claim-old', claimIds: ['claim-old', 'claim-new'] },
    })
  })

  it('rejeu sans réclamation : rapport inchangé', async () => {
    mockPrisma.refusalReport.findUnique.mockResolvedValue(existing)
    expect((await reportRefusal({ ...input, claimId: undefined, claimIds: [] })).alreadyReported).toBe(true)
    expect(mockPrisma.refusalReport.update).not.toHaveBeenCalled()
  })

  it('une autre erreur de base est propagée', async () => {
    mockPrisma.refusalReport.create.mockRejectedValue(new Error('db down'))
    await expect(reportRefusal(input)).rejects.toThrow('db down')
  })
})

describe('cancelRefusal', () => {
  it.each([[1, true], [0, false]])('%i ligne supprimée : %s, limité à cette boutique', async (count, expected) => {
    mockPrisma.refusalReport.deleteMany.mockResolvedValue({ count })
    expect(await cancelRefusal('vendor-1', 'CMD-1')).toBe(expected)
    expect(mockPrisma.refusalReport.deleteMany).toHaveBeenCalledWith({ where: { vendorId: 'vendor-1', orderId: 'CMD-1' } })
  })
})
