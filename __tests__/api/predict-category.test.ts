// /api/predict ne change pas avec les règles par catégorie : il déduit le type
// du motif au lieu de le recevoir du client, donc « Échange uniquement » ne
// s'y applique pas. « Aucun retour » y refuse, comme avant.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mockML = { callMLPredict: vi.fn() }

const returnPolicy = {
  maxClaimDays:            14,
  fraudScoreThreshold:     70,
  acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
  exchangeOnlyCategories:  ['Shoes'],
  nonRefundableCategories: ['Food'],
}

vi.mock('@/lib/prisma', () => ({
  prisma: {
    predictionLog: { create: vi.fn().mockResolvedValue({}) },
    apiKey:        { update: vi.fn().mockResolvedValue({}) },
  },
}))
vi.mock('@/lib/fraud-score', () => ({
  readCustomerActivity:      vi.fn(),
  isKnownCustomer:           vi.fn(),
  computeAdjustedFraudScore: vi.fn(),
}))
vi.mock('@/lib/services/ml', () => mockML)
vi.mock('@/lib/api-key-auth', () => ({
  validateApiKey: vi.fn().mockResolvedValue({
    ok: true,
    keyRecord: { id: 'key-1', vendorId: 'vendor-1', vendor: { returnPolicy } },
  }),
}))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

// Motif sans mot-clé d'échange ni de réparation : type déduit = REFUND.
const body = {
  Customer_Gender:       'Female',
  Customer_Age:          30,
  Customer_Wilaya:       'Alger',
  Customer_Past_Returns: 0,
  Shop_Name:             'MonShop',
  Product_Category:      'Shoes',
  Product_Price_DA:      15000,
  Order_Quantity:        1,
  Total_Amount_DA:       15500,
  Payment_Method:        'CCP',
  Shipping_Method:       'Yalidine',
  Shipping_Cost_DA:      500,
  Return_Reason:         'Changement d’avis',
  Days_to_Return:        5,
  Fraud_Score:           10,
  Is_Suspicious:         0,
}

async function predict(overrides: Record<string, unknown> = {}) {
  const { POST } = await import('@/app/api/predict/route')
  const res = await POST(new NextRequest('http://localhost:3000/api/predict', {
    method:  'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'flw_test' },
    body:    JSON.stringify({ ...body, ...overrides }),
  }))
  return { status: res.status, json: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockML.callMLPredict.mockResolvedValue({
    ok: true,
    prediction: {
      resolution: { prediction: 'Refund', confidence: 0.8, probabilities: { Refund: 0.8 } },
      contract:   { version: 'v-test', degraded: false, unknown_categories: {} },
    },
  })
})

describe('POST /api/predict — règles par catégorie', () => {
  it('catégorie en échange uniquement avec un motif de remboursement : prédiction rendue, pas de refus', async () => {
    const { status, json } = await predict()

    expect(status).toBe(200)
    expect(json.refused).toBeUndefined()
    expect(mockML.callMLPredict).toHaveBeenCalledTimes(1)
  })

  it('catégorie « Aucun retour » : refus NON_REFUNDABLE_CATEGORY, sans appel ML', async () => {
    const { status, json } = await predict({ Product_Category: 'Food' })

    expect(status).toBe(200)
    expect(json).toMatchObject({ refused: true, reason: 'NON_REFUNDABLE_CATEGORY' })
    expect(mockML.callMLPredict).not.toHaveBeenCalled()
  })
})
