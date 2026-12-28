// Même client, même score de fraude par les deux parcours :
//   • POST /api/predict (consultation, lecture seule) ;
//   • ingestClaim (création d'une réclamation).
//
// Le calcul est réel de bout en bout — dossier anti-fraude, détection des
// problèmes produit, score ajusté. Seule la base est simulée, par une petite
// table en mémoire qui applique les filtres `where` reçus : une identité mal
// normalisée par l'un des parcours ne retrouverait pas les mêmes retours.
//
// Is_Suspicious n'est volontairement pas comparé : les deux parcours le
// calculent différemment depuis main (cf. app/api/predict/route.ts et
// lib/services/claim-ingestion.ts).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import type { CustomerFraudRecord } from '@prisma/client'

type Row = Record<string, unknown>
type Where = Record<string, unknown>

const fraudRecord: CustomerFraudRecord = {
  id:              'fraud-1',
  customerEmail:   'client@example.com',
  customerPhone:   '0555000000',
  // Brut : 4×5 + 1×10 + (2−1)×15 = 45.
  totalClaims:     4,
  totalRefusals:   1,
  distinctVendors: 2,
  lastClaimAt:     null,
  lastRefusalAt:   null,
  matchedBy:       'email',
  createdAt:       new Date(),
  updatedAt:       new Date(),
} as CustomerFraudRecord

let seq = 0
function claim(opts: { email: string; reason: string; status?: string; vendorId?: string; product?: string }) {
  seq++
  return {
    id:             `c${seq}`,
    vendorId:       opts.vendorId ?? 'vendor-1',
    status:         opts.status ?? 'APPROVED',
    productName:    opts.product ?? 'Chaussures Nike Air',
    mlInput:        { Return_Reason: opts.reason },
    description:    'Description libre',
    customerEmail:  opts.email,
    customerPhone:  null,
    policyRejected: false,
  }
}

// Deux retours du client sur un produit que cinq autres clients ont aussi
// retourné, acceptés, pour le même motif : problème en confiance haute, les
// deux retours sont neutralisés → 2×5 + 10 + 15 = 35.
const claimsTable = [
  claim({ email: 'client@example.com', reason: 'Mauvaise taille' }),
  claim({ email: 'client@example.com', reason: 'Mauvaise taille' }),
  claim({ email: 'client@example.com', reason: "Changement d'avis", vendorId: 'vendor-2', product: 'Montre' }),
  ...Array.from({ length: 5 }, (_, i) => claim({ email: `autre${i}@example.com`, reason: 'Mauvaise taille' })),
]

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Where[]).some(c => matches(row, c))
    if (cond && typeof cond === 'object' && 'equals' in cond) {
      const { equals, mode } = cond as { equals: string; mode?: string }
      return mode === 'insensitive'
        ? String(row[key]).toLowerCase() === equals.toLowerCase()
        : row[key] === equals
    }
    return row[key] === cond
  })
}

const { mockPrisma, mockML, mockLog, state } = vi.hoisted(() => {
  const state = { failExplainRead: false }
  return {
    state,
    mockLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    mockML:  { callMLPredict: vi.fn() },
    mockPrisma: {
      $transaction:        vi.fn(),
      claim:               { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      customerFraudRecord: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      refusalReport:       { findMany: vi.fn() },
      returnPolicy:        { findUnique: vi.fn() },
      predictionLog:       { create: vi.fn() },
      apiKey:              { update: vi.fn() },
    },
  }
})

const returnPolicy = {
  id: 'policy-1', vendorId: 'vendor-1', maxClaimDays: 14,
  acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'], validationMode: 'MANUAL',
  nonRefundableCategories: [], exchangeOnlyCategories: [], acceptedReturnReasons: [],
  fraudScoreThreshold: 70, fraudReturnThreshold: 4,
}

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/services/ml', () => mockML)
vi.mock('@/lib/logger', () => ({ log: mockLog }))
vi.mock('@/lib/env', () => ({ env: { ML_ENABLED: 'true' } }))
vi.mock('@/lib/api-key-auth', () => ({
  validateApiKey: vi.fn().mockResolvedValue({
    ok: true,
    keyRecord: { id: 'key-1', vendorId: 'vendor-1', vendor: { returnPolicy } },
  }),
}))
vi.mock('@/lib/services/notification', () => ({
  notifyCustomer:       vi.fn().mockResolvedValue(undefined),
  notifyVendorNewClaim: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/telegram/notify', () => ({ telegramNotifyVendorNewClaim: vi.fn().mockResolvedValue(undefined) }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))

const corpsPredict = {
  Customer_Gender: 'Female', Customer_Age: 30, Customer_Wilaya: 'Alger',
  Customer_Past_Returns: 4, Shop_Name: 'MonShop', Product_Category: 'Shoes',
  Product_Price_DA: 15000, Order_Quantity: 1, Total_Amount_DA: 15500,
  Payment_Method: 'CCP', Shipping_Method: 'Yalidine', Shipping_Cost_DA: 500,
  Return_Reason: 'Mauvaise taille', Days_to_Return: 5, Fraud_Score: 0, Is_Suspicious: 0,
}

// Même client des deux côtés, saisi tel qu'un appelant pourrait l'envoyer.
const EMAIL = ' Client@Example.com '

async function scoreViaPredict() {
  const { POST } = await import('@/app/api/predict/route')
  const res = await POST(new NextRequest('http://localhost:3000/api/predict', {
    method:  'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'flw_test' },
    body:    JSON.stringify({ ...corpsPredict, customer_email: EMAIL }),
  }))
  const body = await res.json()
  const sent = mockML.callMLPredict.mock.calls.find(([, o]) => o.context.origin === 'api_predict')![0]
  return { status: res.status, sent: sent.Fraud_Score as number, applied: body.fraud_score_applied }
}

async function scoreViaIngestion() {
  const { ingestClaim } = await import('@/lib/services/claim-ingestion')
  const result = await ingestClaim({
    vendor:        { id: 'vendor-1', companyName: 'MonShop' },
    orderId:       'order-new',
    customerName:  'Client',
    customerEmail: EMAIL,
    customerPhone: null,
    productName:   'Chaussures Nike Air',
    description:   'Description',
    type:          'EXCHANGE',
    source:        'API',
    prediction:    {},
    mlPayload:     { Return_Reason: 'Mauvaise taille' },
  })
  const sent = mockML.callMLPredict.mock.calls.find(([, o]) => o.context.origin === 'ingestion')![0]
  return { sent: sent.Fraud_Score as number, stored: result.ok ? result.claim.fraudScore : null }
}

function writes() {
  return [
    mockPrisma.$transaction, mockPrisma.claim.create, mockPrisma.claim.update, mockPrisma.claim.updateMany,
    mockPrisma.customerFraudRecord.create, mockPrisma.customerFraudRecord.update,
    mockPrisma.customerFraudRecord.updateMany,
  ].reduce((n, fn) => n + fn.mock.calls.length, 0)
}

beforeEach(() => {
  vi.clearAllMocks()
  state.failExplainRead = false

  mockPrisma.claim.findMany.mockImplementation(async (args: { where: Where; distinct?: unknown }) => {
    if (args.distinct) return []   // recompte des vendeurs (best-effort)
    if (state.failExplainRead) throw new Error('db down')
    return claimsTable.filter(c => matches(c, args.where))
  })
  mockPrisma.customerFraudRecord.findFirst.mockImplementation(async ({ where }: { where: Where }) =>
    matches(fraudRecord as unknown as Row, where) ? fraudRecord : null)
  mockPrisma.customerFraudRecord.update.mockResolvedValue(fraudRecord)
  mockPrisma.customerFraudRecord.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.refusalReport.findMany.mockResolvedValue([])
  mockPrisma.returnPolicy.findUnique.mockResolvedValue(returnPolicy)
  mockPrisma.predictionLog.create.mockResolvedValue({})
  mockPrisma.apiKey.update.mockResolvedValue({})
  mockPrisma.claim.update.mockResolvedValue({})
  mockPrisma.$transaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb({
    claim: {
      findFirst: vi.fn().mockResolvedValue(null),
      create:    vi.fn(async ({ data }: { data: Row }) => ({ id: 'claim-new', createdAt: new Date(), ...data })),
    },
    customerFraudRecord: { update: vi.fn() },
  }))

  mockML.callMLPredict.mockImplementation(async (_payload: unknown, opts: { context: { origin: string } }) =>
    opts.context.origin === 'api_predict'
      ? { ok: true, prediction: { resolution: { prediction: 'Exchange', confidence: 0.8, probabilities: {} } } }
      : { ok: false, error: 'off', timedOut: false, attempts: 1 })
})

describe('score de fraude : /api/predict et ingestClaim', () => {
  it('même client, même score ajusté par les deux parcours', async () => {
    const { computeFraudScore } = await import('@/lib/fraud-score')
    expect(computeFraudScore(fraudRecord)).toBe(45)

    const predict = await scoreViaPredict()
    // /api/predict n'a rien écrit (hors journal de prédiction et lastUsedAt).
    expect(writes()).toBe(0)

    const ingestion = await scoreViaIngestion()

    expect(predict.status).toBe(200)
    expect(predict.sent).toBe(35)
    expect(predict.applied).toEqual({ value: 35, source: 'flowmerce_network' })
    expect(ingestion.sent).toBe(predict.sent)
    expect(ingestion.stored).toBe(predict.sent)
  })

  it('lecture des retours expliqués en échec : score brut, identique, des deux côtés', async () => {
    state.failExplainRead = true

    const predict   = await scoreViaPredict()
    expect(writes()).toBe(0)
    const ingestion = await scoreViaIngestion()

    expect(predict.status).toBe(200)
    expect(predict.sent).toBe(45)
    expect(predict.applied).toEqual({ value: 45, source: 'flowmerce_network' })
    expect(ingestion.sent).toBe(45)
    expect(ingestion.stored).toBe(45)

    const origins = mockLog.error.mock.calls
      .filter(([msg]) => msg === 'fraud_score.product_issue_explain_error')
      .map(([, ctx]) => ctx.origin)
    expect(origins).toEqual(['api_predict', 'ingestion'])
  })
})
