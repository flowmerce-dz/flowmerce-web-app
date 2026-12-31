import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockFindMany, mockQueryRaw } = vi.hoisted(() => ({ mockFindMany: vi.fn(), mockQueryRaw: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { claim: { findMany: mockFindMany }, $queryRaw: mockQueryRaw } }))

import {
  customerIdentities,
  detectProductIssues,
  EVIDENCE_STATUSES,
  explainCustomerPastReturns,
  explainReturns,
  PRODUCT_RELATED_REASONS,
  type ProductReturn,
} from '@/lib/services/product-issues'
import { productKey } from '@/lib/services/product-returns'
import { computeAdjustedFraudScore, computeFraudScore, type CustomerActivity } from '@/lib/fraud-score'
import { RETURN_REASONS } from '@/lib/constants'

beforeEach(() => {
  vi.clearAllMocks()
})

// Fabrique de réclamations telles que main les stocke : le motif est dans
// mlInput.Return_Reason (ou, à défaut, dans la description), le produit est
// identifié par son nom. `n` clients différents, sauf `sameCustomer`.
// Acceptées par défaut : c'est le cas où elles comptent comme preuve.
let seq = 0
function claims(
  n: number,
  reason: string | null,
  opts: {
    product?: string; sameCustomer?: string; vendorId?: string
    phone?: string | null; status?: string; inDescription?: boolean
  } = {},
) {
  return Array.from({ length: n }, () => {
    seq++
    const inDescription = opts.inDescription && reason
    return {
      id:            `c${seq}`,
      vendorId:      opts.vendorId ?? 'v1',
      status:        opts.status ?? 'APPROVED',
      productName:   opts.product ?? 'Chaussures Nike Air',
      mlInput:       reason && !inDescription ? { Return_Reason: reason } : null,
      description:   inDescription ? `Motif : ${reason} — Détails : rien` : 'Description libre',
      customerEmail: opts.sameCustomer ?? `client${seq}@exemple.dz`,
      customerPhone: opts.phone ?? null,
    }
  })
}

const asReturn = (c: ReturnType<typeof claims>[number]): ProductReturn => ({
  claimId:    c.id,
  productKey: productKey(c.productName),
  reason:     ((c.mlInput as { Return_Reason?: string } | null)?.Return_Reason ?? null) as ProductReturn['reason'],
  identities: customerIdentities(c.customerEmail, c.customerPhone),
  status:     c.status,
})

// ─────────────────────────────────────────────────────────────
describe('identité client', () => {
  it('identifie un client par son e-mail ET son téléphone', () => {
    expect(customerIdentities(' A@B.DZ ', '0555')).toEqual(['email:a@b.dz', 'phone:0555'])
    expect(customerIdentities(null, '0555')).toEqual(['phone:0555'])
    expect(customerIdentities(null, null)).toEqual([])
  })

  it('un numéro écrit autrement reste le même client', () => {
    expect(customerIdentities(null, '+213 555 11 22 33')).toEqual(customerIdentities(null, '0555112233'))
  })
})

// ─────────────────────────────────────────────────────────────
describe('détection des problèmes collectifs (par motif)', () => {
  it('détecte « Mauvaise taille » signalé par 14 clients sur 20 retours (confiance haute)', () => {
    const rs = [...claims(14, 'Mauvaise taille'), ...claims(6, 'Produit défectueux')].map(asReturn)
    const issue = detectProductIssues(rs).find(i => i.reason === 'Mauvaise taille')!
    expect(issue).toMatchObject({ returns: 14, distinctCustomers: 14, productReturns: 20, confidence: 'high' })
    expect(issue.share).toBeCloseTo(0.7)
  })

  it('retient une confiance moyenne entre les deux seuils', () => {
    const rs = [...claims(3, 'Mauvaise taille'), ...claims(5, 'Produit défectueux')].map(asReturn)
    const issue = detectProductIssues(rs).find(i => i.reason === 'Mauvaise taille')!
    expect(issue.confidence).toBe('medium')   // 3 clients, 37,5 %
  })

  it("ne confond pas plusieurs retours d'un même client avec plusieurs clients", () => {
    const rs = claims(10, 'Mauvaise taille', { sameCustomer: 'fraudeur@exemple.dz' }).map(asReturn)
    expect(detectProductIssues(rs)).toEqual([])
  })

  it('ignore un motif trop minoritaire parmi les retours du produit', () => {
    const rs = [...claims(3, 'Mauvaise taille'), ...claims(17, 'Produit défectueux')].map(asReturn)
    expect(detectProductIssues(rs).map(i => i.reason)).toEqual(['Produit défectueux'])
  })

  it("n'en fait jamais un problème produit pour « Changement d'avis »", () => {
    const rs = claims(8, "Changement d'avis").map(asReturn)
    expect(detectProductIssues(rs)).toEqual([])
  })

  it('seul « Changement d’avis » est exclu des motifs liés au produit', () => {
    for (const r of RETURN_REASONS) {
      expect(PRODUCT_RELATED_REASONS[r]).toBe(r !== "Changement d'avis")
    }
  })

  it('ignore les retours sans motif reconnu', () => {
    const rs = claims(8, null).map(asReturn)
    expect(detectProductIssues(rs)).toEqual([])
  })

  it('ne mélange pas deux produits, mais regroupe un même nom écrit différemment', () => {
    const split = [
      ...claims(2, 'Mauvaise taille', { product: 'Produit A' }),
      ...claims(2, 'Mauvaise taille', { product: 'Produit B' }),
    ].map(asReturn)
    expect(detectProductIssues(split)).toEqual([])

    const sameName = [
      ...claims(2, 'Mauvaise taille', { product: 'Chaussures Nike Air' }),
      ...claims(1, 'Mauvaise taille', { product: '  chaussures  NIKE air ' }),
    ].map(asReturn)
    expect(detectProductIssues(sameName)).toHaveLength(1)
  })
})

// ─────────────────────────────────────────────────────────────
describe('isolation entre boutiques', () => {
  it('un même produit chez deux vendeurs ne forme pas un problème commun', () => {
    const all = [
      ...claims(2, 'Mauvaise taille', { vendorId: 'A' }),
      ...claims(2, 'Mauvaise taille', { vendorId: 'B' }),
    ]
    expect(explainReturns([all[0]], all).explained).toEqual([])
  })

  it('les problèmes sont détectés boutique par boutique', () => {
    const shopA = claims(4, 'Mauvaise taille', { vendorId: 'A' })
    const shopB = claims(1, 'Mauvaise taille', { vendorId: 'B' })
    const all = [...shopA, ...shopB]
    expect(explainReturns([shopA[0]], all).explained).toHaveLength(1)
    expect(explainReturns([shopB[0]], all).explained).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────
describe('correction du score de fraude', () => {
  const activity = (over: Partial<CustomerActivity> = {}): CustomerActivity => ({
    totalClaims: 4, refusalPoints: 0, totalRefusals: 0, distinctVendors: 1, ...over,
  })

  it('explique les retours du client liés à un problème collectif', () => {
    const product = [...claims(6, 'Mauvaise taille'), ...claims(2, 'Produit défectueux')]
    const customer = product[0]
    const e = explainReturns([customer], product)
    expect(e.explained).toEqual([
      expect.objectContaining({ claimId: customer.id, reason: 'Mauvaise taille', confidence: 'high', discount: 1 }),
    ])
    expect(e.discount).toBe(1)
  })

  it('lit aussi le motif écrit dans la description', () => {
    const product = claims(6, 'Mauvaise taille', { inDescription: true })
    expect(explainReturns([product[0]], product).discount).toBe(1)
  })

  it('compte à moitié un retour expliqué avec une confiance moyenne', () => {
    // 4 « Mauvaise taille » dont celui du client, retiré de la preuve :
    // 3 AUTRES clients, 3/8 = 37,5 %.
    const product = [...claims(4, 'Mauvaise taille'), ...claims(5, 'Produit défectueux')]
    expect(explainReturns([product[0]], product).discount).toBe(0.5)
  })

  it("n'explique pas un retour sans lien avec le problème détecté", () => {
    const product = [...claims(6, 'Mauvaise taille'), ...claims(2, 'Produit défectueux')]
    const unrelated = product[product.length - 1]
    expect(explainReturns([unrelated], product).explained).toEqual([])
  })

  it('neutralise la contribution des retours expliqués, et elle seule', () => {
    const r = activity({ totalClaims: 4, refusalPoints: 20, distinctVendors: 3 })
    // brut : 4×5 + 2×10 + (3-1)×15 = 20 + 20 + 30 = 70
    expect(computeFraudScore(r)).toBe(70)
    expect(computeAdjustedFraudScore(r, 3)).toEqual({
      rawScore: 70, adjustedScore: 55, pastReturns: 4, adjustedPastReturns: 1,
    })
  })

  it('ne fait pas baisser les autres signaux de fraude, même tout expliqué', () => {
    const adj = computeAdjustedFraudScore(activity({ totalClaims: 2, refusalPoints: 30, distinctVendors: 2 }), 10)
    expect(adj.adjustedPastReturns).toBe(0)
    expect(adj.adjustedScore).toBe(30 + 15)   // refus + réseau intacts
  })

  it('sans retour expliqué, le score reste exactement le score brut', () => {
    const r = activity()
    expect(computeAdjustedFraudScore(r, 0)).toEqual({
      rawScore: computeFraudScore(r), adjustedScore: computeFraudScore(r), pastReturns: 4, adjustedPastReturns: 4,
    })
  })

  it("ignore une remise invalide plutôt que d'inventer un score", () => {
    expect(computeAdjustedFraudScore(activity(), Number.NaN).adjustedScore).toBe(20)
    expect(computeAdjustedFraudScore(activity(), -3).adjustedScore).toBe(20)
  })

  it('lecture en base : cherche par identité du client, puis les retours des produits concernés', async () => {
    const product = [...claims(5, 'Mauvaise taille'), ...claims(1, 'Produit défectueux')]
    const own = product[0]
    mockFindMany.mockResolvedValueOnce([own]).mockResolvedValueOnce(product)

    // Retours portant ce téléphone, quelle que soit son écriture.
    mockQueryRaw.mockResolvedValueOnce([{ id: own.id }])

    const e = await explainCustomerPastReturns(own.customerEmail, '0555112233')
    expect(e.explained.map(x => x.claimId)).toEqual([own.id])

    const first = mockFindMany.mock.calls[0][0].where
    expect(first.OR).toEqual([{ customerEmail: own.customerEmail }, { id: { in: [own.id] } }])
    expect(first.policyRejected).toBe(false)
    const second = mockFindMany.mock.calls[1][0].where
    expect(second.OR).toEqual([
      { vendorId: 'v1', productName: { equals: 'Chaussures Nike Air', mode: 'insensitive' } },
    ])
  })

  it('lecture en base : les produits sont relus quel que soit le statut, pour relier les identités', async () => {
    const product = claims(4, 'Mauvaise taille')
    mockFindMany.mockResolvedValueOnce([product[0]]).mockResolvedValueOnce(product)
    await explainCustomerPastReturns(product[0].customerEmail, null)
    expect(mockFindMany.mock.calls[1][0].where).not.toHaveProperty('status')
  })

  it('lecture en base : aucun produit relu si le client n’a aucun retour exploitable', async () => {
    mockFindMany.mockResolvedValueOnce(claims(2, null))
    expect(await explainCustomerPastReturns('x@x.dz', null)).toEqual({ discount: 0, explained: [] })
    expect(mockFindMany).toHaveBeenCalledTimes(1)
  })

  it('sans identité client, aucune lecture et aucun ajustement', async () => {
    expect(await explainCustomerPastReturns(null, null)).toEqual({ discount: 0, explained: [] })
    expect(mockFindMany).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────
// Garde-fous anti-manipulation (repris de develop)
// ─────────────────────────────────────────────────────────────
describe("anti-manipulation : un client ne peut pas s'excuser lui-même", () => {
  it('fusionne en un seul client des e-mails différents partageant un téléphone', () => {
    const rs = claims(5, 'Mauvaise taille', { phone: '0555000000' }).map(asReturn)
    expect(detectProductIssues(rs)).toEqual([])
  })

  it("n'utilise jamais les comptes liés au client comme preuve de son propre problème", () => {
    const own    = claims(1, 'Mauvaise taille', { sameCustomer: 'fraudeur@x.dz', phone: '0559' })
    const sock   = claims(3, 'Mauvaise taille', { phone: '0559' })
    const honest = claims(2, 'Mauvaise taille')
    expect(explainReturns(own, [...own, ...sock, ...honest]).explained).toEqual([])
  })

  it('exclut une identité liée même par une réclamation qui ne compte pas comme preuve', () => {
    const own    = claims(1, 'Mauvaise taille', { sameCustomer: 'f@x.dz', phone: '0559' })
    const link   = claims(1, 'Mauvaise taille', { sameCustomer: 'g@x.dz', phone: '0559', status: 'PENDING' })
    const sock   = claims(2, 'Mauvaise taille', { sameCustomer: 'g@x.dz', phone: '0777' })
    const honest = claims(2, 'Mauvaise taille')
    expect(explainReturns(own, [...own, ...link, ...sock, ...honest]).explained).toEqual([])
  })

  it('ne retient comme preuve que des réclamations acceptées par le marchand', () => {
    const own     = claims(1, 'Mauvaise taille')
    const pending = claims(4, 'Mauvaise taille', { status: 'PENDING' })
    const refused = claims(4, 'Mauvaise taille', { status: 'REJECTED' })
    expect(explainReturns(own, [...own, ...pending, ...refused]).explained).toEqual([])

    const accepted = claims(3, 'Mauvaise taille', { status: 'APPROVED' })
    expect(explainReturns(own, [...own, ...pending, ...accepted]).explained).toHaveLength(1)
  })

  it('seul APPROVED compte comme preuve', () => {
    expect(EVIDENCE_STATUSES).toEqual(['APPROVED'])
  })

  // IN_PROGRESS = « en cours d'examen » par le marchand, AVANT toute
  // acceptation (lib/claim-transitions.ts) : ce n'est pas une preuve.
  it('des réclamations IN_PROGRESS ne créent jamais un problème produit', () => {
    const inReview = claims(8, 'Mauvaise taille', { status: 'IN_PROGRESS' })

    // Volume et part qui suffiraient en confiance haute si elles étaient acceptées.
    expect(detectProductIssues(inReview.map(asReturn))).toHaveLength(1)
    expect(detectProductIssues(inReview.map(asReturn), { evidenceStatuses: EVIDENCE_STATUSES })).toEqual([])

    const own = claims(1, 'Mauvaise taille')
    expect(explainReturns(own, [...own, ...inReview])).toEqual({ discount: 0, explained: [] })

    // Ni seules, ni en complément de réclamations acceptées trop peu nombreuses.
    const approved = claims(2, 'Mauvaise taille')
    expect(explainReturns(own, [...own, ...approved, ...inReview]).explained).toEqual([])
  })

  it("n'excuse jamais un retour du client que le marchand a refusé", () => {
    const own    = claims(1, 'Mauvaise taille', { status: 'REJECTED' })
    const others = claims(6, 'Mauvaise taille')
    expect(explainReturns(own, [...own, ...others]).explained).toEqual([])
  })

  it("exclut aussi les identités portées par d'anciennes réclamations du client", () => {
    const own    = claims(1, 'Mauvaise taille', { sameCustomer: 'nouveau@x.dz', phone: '0559' })
    const older  = claims(1, 'Mauvaise taille', { sameCustomer: 'ancien@x.dz',  phone: '0559' })
    const asOld  = claims(2, 'Mauvaise taille', { sameCustomer: 'ancien@x.dz' })
    const honest = claims(2, 'Mauvaise taille')
    expect(explainReturns([...own, ...older], [...own, ...asOld, ...honest]).explained).toEqual([])
  })
})
