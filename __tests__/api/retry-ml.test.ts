// C-05 — Le worker de reprise mène la réclamation jusqu'à son état final.
//
// Scénario de l'audit : rendre le ML indisponible, soumettre une réclamation,
// remettre le ML en service, déclencher le cron. Avant correction on obtenait
// `aiDecision = "Reject"`, `status = "PENDING"`, aucun email. La réclamation
// restait en attente indéfiniment.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mockPrisma = {
  $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  claimDecisionEvent: { create: vi.fn() },
  claim: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  returnPolicy: { findUnique: vi.fn() },
}

const mockML = { callMLPredict: vi.fn() }
const mockNotify = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/services/ml', () => mockML)
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: mockNotify }))
// after() exige un contexte de requête Next, absent en test : le callback est
// exécuté immédiatement pour que la notification reste observable.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))
// Interrupteur ML modifiable par test : activé par défaut.
const mockEnv = { CRON_SECRET: 'cron-secret-test', ML_ENABLED: 'true' }
vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const claimBloquee = {
  id:            'claim-1',
  mlInput:       { Shop_Name: 'Ma Boutique', Return_Reason: 'Mauvaise taille' },
  mlAttempts:    1,
  vendorId:      'vendor-1',
  status:        'PENDING',
  type:          'EXCHANGE',
  orderDate:     new Date('2026-08-01'),
  deliveryDate:  null as Date | null,
  prediction:    { shopName: 'Ma Boutique' },
  customerName:  'Client Test',
  customerEmail: 'client@example.com',
  customerPhone: null,
  orderId:       'order-1',
}

function requete(secret = 'cron-secret-test') {
  return new NextRequest('http://localhost:3000/api/cron/retry-ml', {
    headers: { authorization: `Bearer ${secret}` },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockEnv.ML_ENABLED = 'true'
  mockPrisma.claim.update.mockResolvedValue({})
  mockPrisma.claim.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.returnPolicy.findUnique.mockResolvedValue({
    validationMode: 'MANUAL', maxClaimDays: 14,
    nonRefundableCategories: [], exchangeOnlyCategories: [],
    acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'],
  })
})

describe('GET /api/cron/retry-ml', () => {
  it('refuse un secret invalide', async () => {
    const { GET } = await import('@/app/api/cron/retry-ml/route')
    expect((await GET(requete('mauvais'))).status).toBe(401)
  })

  it('refuse un en-tête absent, un préfixe ou une longueur différents ; aucune lecture en base', async () => {
    const { GET } = await import('@/app/api/cron/retry-ml/route')
    const sans = new NextRequest('http://localhost:3000/api/cron/retry-ml')
    expect((await GET(sans)).status).toBe(401)
    expect((await GET(requete('cron-secret-tes'))).status).toBe(401)
    expect((await GET(requete('cron-secret-tesT'))).status).toBe(401)
    expect(mockPrisma.claim.findMany).not.toHaveBeenCalled()
  })

  it('secret absent de la configuration : tout est refusé, même « Bearer undefined »', async () => {
    const { GET } = await import('@/app/api/cron/retry-ml/route')
    const saved = mockEnv.CRON_SECRET
    delete (mockEnv as { CRON_SECRET?: string }).CRON_SECRET
    try {
      expect((await GET(requete('undefined'))).status).toBe(401)
    } finally {
      mockEnv.CRON_SECRET = saved
    }
  })

  it('comparaison en temps constant (safeEqual), pas ===', async () => {
    const source = await import('node:fs').then((fs) => fs.readFileSync('app/api/cron/retry-ml/route.ts', 'utf8'))
    expect(source).toMatch(/safeEqual\(auth \?\? "", `Bearer \$\{env\.CRON_SECRET\}`\)/)
    expect(source).not.toMatch(/auth !== `Bearer/)
  })

  it("ne rejoue rien quand ML_ENABLED n'est pas \"true\"", async () => {
    mockEnv.ML_ENABLED = 'false'
    mockPrisma.claim.findMany.mockResolvedValue([claimBloquee])

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    const body = await (await GET(requete())).json()

    expect(body).toEqual({ processed: 0, recovered: 0, stillFailing: 0, alreadyResolved: 0 })
    expect(mockPrisma.claim.findMany).not.toHaveBeenCalled()
    expect(mockML.callMLPredict).not.toHaveBeenCalled()
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('applique le refus et notifie quand la reprise réussit', async () => {
    mockPrisma.claim.findMany.mockResolvedValue([claimBloquee])
    mockML.callMLPredict.mockResolvedValue({
      ok: true,
      prediction: { resolution: { prediction: 'Reject', probabilities: { Reject: 0.95 } } },
    })

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    const body = await (await GET(requete())).json()

    expect(body.recovered).toBe(1)
    // Le statut est écrit — c'était précisément ce qui manquait.
    expect(mockPrisma.claim.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'claim-1', status: 'PENDING' },
        data:  expect.objectContaining({ status: 'REJECTED' }),
      }),
    )
    // …et le client est informé.
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockNotify.mock.calls[0][0]).toMatchObject({
      status: 'REJECTED', aiDecision: 'Reject', orderId: 'order-1',
    })
  })

  it('approuve en AI_AUTO quand la reprise ramène Exchange', async () => {
    mockPrisma.returnPolicy.findUnique.mockResolvedValue({
      validationMode: 'AI_AUTO', maxClaimDays: 14,
      nonRefundableCategories: [], exchangeOnlyCategories: [],
      acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'],
    })
    mockPrisma.claim.findMany.mockResolvedValue([claimBloquee])
    mockML.callMLPredict.mockResolvedValue({
      ok: true,
      prediction: { resolution: { prediction: 'Exchange', probabilities: { Exchange: 0.9 } } },
    })

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    await GET(requete())

    expect(mockPrisma.claim.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'APPROVED' }) }),
    )
  })

  it('AI_AUTO : téléphone non vérifié, la reprise laisse la réclamation en attente', async () => {
    mockPrisma.returnPolicy.findUnique.mockResolvedValue({
      validationMode: 'AI_AUTO', maxClaimDays: 14,
      nonRefundableCategories: [], exchangeOnlyCategories: [],
      acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'],
    })
    mockPrisma.claim.findMany.mockResolvedValue([{ ...claimBloquee, customerPhoneVerified: false }])
    mockML.callMLPredict.mockResolvedValue({
      ok: true,
      prediction: { resolution: { prediction: 'Exchange', probabilities: { Exchange: 0.9 } } },
    })

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    await GET(requete())

    expect(mockPrisma.claim.findMany.mock.calls[0][0].select).toMatchObject({ customerPhoneVerified: true })
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'APPROVED' }) }),
    )
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('compte le délai depuis la livraison, comme à la soumission', async () => {
    const ilYA = (jours: number) => new Date(Date.now() - jours * 86_400_000)
    mockPrisma.claim.findMany.mockResolvedValue([
      { ...claimBloquee, type: 'REFUND', orderDate: ilYA(22), deliveryDate: ilYA(2) },
    ])
    mockML.callMLPredict.mockResolvedValue({
      ok: true,
      prediction: { resolution: { prediction: 'Exchange', probabilities: { Exchange: 0.9 } } },
    })

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    await GET(requete())

    expect(mockPrisma.claim.findMany.mock.calls[0][0].select.deliveryDate).toBe(true)
    expect(mockPrisma.claim.update.mock.calls[0][0].data.prediction.refundEligible).toBe(true)
  })

  it('compte les échecs sans toucher au statut', async () => {
    mockPrisma.claim.findMany.mockResolvedValue([claimBloquee])
    mockML.callMLPredict.mockResolvedValue({
      ok: false, timedOut: true, error: 'timeout', retryable: true, attempts: 1,
    })

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    const body = await (await GET(requete())).json()

    expect(body.stillFailing).toBe(1)
    expect(body.recovered).toBe(0)
    expect(mockPrisma.claim.updateMany).not.toHaveBeenCalled()
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('est idempotent : un second passage ne renotifie pas', async () => {
    mockPrisma.claim.findMany.mockResolvedValue([claimBloquee])
    mockML.callMLPredict.mockResolvedValue({
      ok: true,
      prediction: { resolution: { prediction: 'Reject', probabilities: { Reject: 0.95 } } },
    })

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    await GET(requete())

    // Deuxième exécution : la réclamation n'est plus PENDING.
    mockPrisma.claim.updateMany.mockResolvedValue({ count: 0 })
    const body = await (await GET(requete())).json()

    expect(body.alreadyResolved).toBe(1)
    expect(body.recovered).toBe(0)
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })

  it('abandonne une réclamation marquée mlFailed sans mlInput', async () => {
    mockPrisma.claim.findMany.mockResolvedValue([{ ...claimBloquee, mlInput: null }])

    const { GET } = await import('@/app/api/cron/retry-ml/route')
    await GET(requete())

    expect(mockML.callMLPredict).not.toHaveBeenCalled()
    expect(mockPrisma.claim.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { mlFailed: false, mlAttempts: 6 } }),
    )
  })
})
