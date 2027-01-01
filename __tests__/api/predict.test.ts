// C-06 — /api/predict.
//
// Deux défauts corrigés :
//   (a) la route lisait `rawBody.customer_email` / `customer_phone`, deux clés
//       hors contrat qui valaient donc toujours `undefined` : chaque appel
//       créait un `CustomerFraudRecord` vide, dans une table interrogée par
//       index sur email/téléphone ;
//   (b) `rawBody.Fraud_Score` était écrasé par le score de ce compte vierge,
//       c'est-à-dire 0 — le modèle recevait systématiquement `Is_Suspicious = 0`
//       et `fraud_score_bin = 0`, quelle que soit la valeur transmise.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { FRAUD_LEVELS } from '@/lib/fraud-levels'

const mockPrisma = {
  predictionLog: { create: vi.fn().mockResolvedValue({}) },
  apiKey:        { update: vi.fn().mockResolvedValue({}) },
  customerFraudRecord: { findFirst: vi.fn(), create: vi.fn() },
}

const mockFraud = {
  readCustomerActivity: vi.fn(),
  isKnownCustomer:      vi.fn(),
  recordClaim:          vi.fn(),
  computeFraudScore:    vi.fn(),
  // Sans retour expliqué, score ajusté = score brut simulé. Avec remise : −5
  // par retour expliqué, comme la composante « nombre de retours ».
  computeAdjustedFraudScore: vi.fn((record: { totalClaims?: number }, discount: number) => {
    const raw = mockFraud.computeFraudScore(record) as number
    return {
      rawScore:            raw,
      adjustedScore:       discount > 0 ? Math.max(raw - discount * 5, 0) : raw,
      pastReturns:         record.totalClaims ?? 0,
      adjustedPastReturns: Math.max((record.totalClaims ?? 0) - discount, 0),
    }
  }),
}

const mockExplain = vi.fn()

const mockML = { callMLPredict: vi.fn() }
const mockLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

const keyRecord = {
  id:       'key-1',
  vendorId: 'vendor-1',
  vendor:   {
    returnPolicy: {
      maxClaimDays: 14, fraudScoreThreshold: 70,
      nonRefundableCategories: [], exchangeOnlyCategories: [],
      acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'],
    },
  },
}

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/fraud-score', () => mockFraud)
vi.mock('@/lib/services/product-issues', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/product-issues')>()),
  explainCustomerPastReturns: (...args: unknown[]) => mockExplain(...args),
}))
vi.mock('@/lib/services/ml', () => mockML)
vi.mock('@/lib/api-key-auth', () => ({
  validateApiKey: vi.fn().mockResolvedValue({ ok: true, keyRecord }),
}))
vi.mock('@/lib/logger', () => ({ log: mockLog }))

const corpsValide = {
  Customer_Gender:       'Female',
  Customer_Age:          30,
  Customer_Wilaya:       'Alger',
  Customer_Past_Returns: 3,
  Shop_Name:             'MonShop',
  Product_Category:      'Electronics',
  Product_Price_DA:      15000,
  Order_Quantity:        1,
  Total_Amount_DA:       15500,
  Payment_Method:        'CCP',
  Shipping_Method:       'Yalidine',
  Shipping_Cost_DA:      500,
  Return_Reason:         'Produit défectueux',
  Days_to_Return:        5,
  Fraud_Score:           42,
  Is_Suspicious:         0,
}

function requete(body: Record<string, unknown>) {
  return new NextRequest('http://localhost:3000/api/predict', {
    method:  'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'flw_test' },
    body:    JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockFraud.isKnownCustomer.mockReturnValue(true)
  mockExplain.mockResolvedValue({ discount: 0, explained: [] })
  mockML.callMLPredict.mockResolvedValue({
    ok: true,
    prediction: {
      resolution: { prediction: 'Exchange', confidence: 0.8, probabilities: { Exchange: 0.8 } },
      contract:   { version: 'v-test', degraded: false, unknown_categories: {} },
    },
  })
})

describe('POST /api/predict', () => {
  // ── (a) Plus de ligne orpheline ─────────────────────────────────────────
  it('ne crée aucun enregistrement de fraude', async () => {
    const { POST } = await import('@/app/api/predict/route')
    await POST(requete(corpsValide))

    expect(mockFraud.recordClaim).not.toHaveBeenCalled()
    expect(mockPrisma.customerFraudRecord.create).not.toHaveBeenCalled()
  })

  it('ne consulte même pas la base sans identification du client', async () => {
    const { POST } = await import('@/app/api/predict/route')
    await POST(requete(corpsValide))

    expect(mockFraud.readCustomerActivity).not.toHaveBeenCalled()
  })

  it('journalise la prédiction sans aucun identifiant du client', async () => {
    mockFraud.readCustomerActivity.mockResolvedValue({ totalClaims: 0 })
    const { POST } = await import('@/app/api/predict/route')
    await POST(requete({
      ...corpsValide, Customer_ID: 'CUST-1024', customer_email: 'client@example.com', customer_phone: '0555112233',
    }))

    const { input } = mockPrisma.predictionLog.create.mock.calls[0][0].data
    expect(input).toMatchObject({ Customer_Age: 30, Shop_Name: 'MonShop' })
    expect(input).not.toHaveProperty('Customer_ID')
    expect(JSON.stringify(input)).not.toMatch(/CUST-1024|client@example\.com|0555112233/)
    // Le modèle reçoit toujours le même contrat.
    expect(mockML.callMLPredict.mock.calls[0][0]).toMatchObject({ Customer_ID: 'CUST-1024' })
  })

  // ── (b) Le Fraud_Score transmis n'est plus neutralisé ───────────────────
  it('conserve le Fraud_Score de l\'appelant quand le client n\'est pas identifié', async () => {
    const { POST } = await import('@/app/api/predict/route')
    const res = await POST(requete(corpsValide))
    const body = await res.json()

    expect(mockML.callMLPredict).toHaveBeenCalledWith(
      expect.objectContaining({ Fraud_Score: 42 }),
      expect.anything(),
    )
    expect(body.fraud_score_applied).toEqual({ value: 42, source: 'caller' })
  })

  it('remplace le score par celui du réseau quand le client est identifié', async () => {
    mockFraud.readCustomerActivity.mockResolvedValue({ totalClaims: 1 })
    mockFraud.computeFraudScore.mockReturnValue(75)

    const { POST } = await import('@/app/api/predict/route')
    const body = await (await POST(
      requete({ ...corpsValide, customer_email: 'client@example.com' }),
    )).json()

    // Le score est celui que voit la boutique de la clé.
    expect(mockFraud.readCustomerActivity).toHaveBeenCalledWith({ email: 'client@example.com', phone: null }, 'vendor-1')
    expect(body.fraud_score_applied).toEqual({ value: 75, source: 'flowmerce_network' })
  })

  it('conserve le score transmis si le client est inconnu pour cette boutique', async () => {
    mockFraud.readCustomerActivity.mockResolvedValue({ totalClaims: 0 })
    mockFraud.isKnownCustomer.mockReturnValue(false)
    mockFraud.computeFraudScore.mockReturnValue(0)

    const { POST } = await import('@/app/api/predict/route')
    const res = await POST(requete({ ...corpsValide, customer_email: 'inconnu@example.com' }))
    expect((await res.json()).fraud_score_applied).toEqual({ value: 42, source: 'caller' })

    expect(mockML.callMLPredict).toHaveBeenCalledWith(
      expect.objectContaining({ Fraud_Score: 42 }),
      expect.anything(),
    )
  })

  // ── Ajustement par problème produit ─────────────────────────────────────
  it('applique le score ajusté par les retours expliqués, sans rien révéler de ces retours', async () => {
    mockFraud.readCustomerActivity.mockResolvedValue({ totalClaims: 4 })
    mockFraud.computeFraudScore.mockReturnValue(45)
    mockExplain.mockResolvedValue({
      discount: 2,
      explained: [
        { claimId: 'c-autre-boutique', vendorId: 'vendor-2', productKey: 'nike air', reason: 'Mauvaise taille', confidence: 'high', discount: 1 },
        { claimId: 'c-meme-boutique',  vendorId: 'vendor-1', productKey: 'nike air', reason: 'Mauvaise taille', confidence: 'high', discount: 1 },
      ],
    })

    const { POST } = await import('@/app/api/predict/route')
    const res  = await POST(requete({ ...corpsValide, customer_email: ' Client@Example.com ' }))
    const body = await res.json()

    // Identité normalisée comme dans les réclamations stockées.
    expect(mockExplain).toHaveBeenCalledWith('client@example.com', null)
    expect(mockML.callMLPredict).toHaveBeenCalledWith(
      expect.objectContaining({ Fraud_Score: 35 }),
      expect.anything(),
    )
    expect(body.fraud_score_applied).toEqual({ value: 35, source: 'flowmerce_network' })

    // Rien d'une autre boutique — ni de celle-ci — dans la réponse.
    const raw = JSON.stringify(body)
    for (const secret of ['c-autre-boutique', 'vendor-2', 'c-meme-boutique', 'nike air', 'explained', 'discount']) {
      expect(raw).not.toContain(secret)
    }
  })

  it("retombe sur le score brut si la lecture des retours expliqués échoue", async () => {
    mockFraud.readCustomerActivity.mockResolvedValue({ totalClaims: 4 })
    mockFraud.computeFraudScore.mockReturnValue(45)
    mockExplain.mockRejectedValue(new Error('db down'))

    const { POST } = await import('@/app/api/predict/route')
    const res  = await POST(requete({ ...corpsValide, customer_email: 'client@example.com' }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mockML.callMLPredict).toHaveBeenCalledWith(
      expect.objectContaining({ Fraud_Score: 45 }),
      expect.anything(),
    )
    expect(body.fraud_score_applied).toEqual({ value: 45, source: 'flowmerce_network' })
    expect(mockLog.error).toHaveBeenCalledWith(
      'fraud_score.product_issue_explain_error',
      expect.objectContaining({ origin: 'api_predict', vendorId: 'vendor-1' }),
    )
    // Toujours en lecture seule.
    expect(mockFraud.recordClaim).not.toHaveBeenCalled()
    expect(mockPrisma.customerFraudRecord.create).not.toHaveBeenCalled()
  })

  it('propage le score au seuil vendeur : Is_Suspicious devient 1', async () => {
    const { POST } = await import('@/app/api/predict/route')
    await POST(requete({ ...corpsValide, Fraud_Score: 85 }))

    expect(mockML.callMLPredict).toHaveBeenCalledWith(
      expect.objectContaining({ Fraud_Score: 85, Is_Suspicious: 1 }),
      expect.anything(),
    )
  })

  // Niveaux de protection (lib/fraud-levels) : un seuil bas alerte davantage.
  it.each([
    ['STRICT',   1],
    ['FLEXIBLE', 0],
  ])('score de 50 avec le niveau %s : Is_Suspicious = %i', async (id, expected) => {
    const policy = keyRecord.vendor.returnPolicy
    const before = policy.fraudScoreThreshold
    policy.fraudScoreThreshold = FRAUD_LEVELS.find((l) => l.id === id)!.threshold
    try {
      const { POST } = await import('@/app/api/predict/route')
      await POST(requete({ ...corpsValide, Fraud_Score: 50, Is_Suspicious: 0 }))

      expect(mockML.callMLPredict).toHaveBeenCalledWith(
        expect.objectContaining({ Fraud_Score: 50, Is_Suspicious: expected }),
        expect.anything(),
      )
    } finally {
      policy.fraudScoreThreshold = before
    }
  })

  // ── Contrat ML ──────────────────────────────────────────────────────────
  it('traduit le vocabulaire catégoriel avant l\'appel', async () => {
    const { POST } = await import('@/app/api/predict/route')
    await POST(requete(corpsValide))

    expect(mockML.callMLPredict).toHaveBeenCalledWith(
      expect.objectContaining({
        Product_Category: 'Électronique',
        Payment_Method:   'CCP',
        Shipping_Method:  'Yalidine',
        Customer_Gender:  'Female',
        Customer_Wilaya:  'Alger',
      }),
      expect.anything(),
    )
  })

  it('n\'envoie aucun champ hors contrat ML', async () => {
    const { POST } = await import('@/app/api/predict/route')
    await POST(requete({
      ...corpsValide,
      customer_email:          'client@example.com',
      Customer_Satisfaction:   4,
      Refund_Amount_DA:        1000,
      Return_Shipping_Paid_By: 'Marchand',
      champ_proprietaire:      'xyz',
    }))

    const payload = mockML.callMLPredict.mock.calls[0][0]
    for (const interdit of [
      'customer_email', 'Customer_Satisfaction', 'Refund_Amount_DA',
      'Return_Shipping_Paid_By', 'champ_proprietaire',
    ]) {
      expect(payload).not.toHaveProperty(interdit)
    }
  })

  it('n\'exige plus Customer_Satisfaction', async () => {
    const { POST } = await import('@/app/api/predict/route')
    expect((await POST(requete(corpsValide))).status).toBe(200)
  })

  it('refuse un champ requis manquant', async () => {
    const { Shop_Name, ...incomplet } = corpsValide
    const { POST } = await import('@/app/api/predict/route')
    const res = await POST(requete(incomplet))

    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('Shop_Name')
  })

  it('remonte l\'état du contrat renvoyé par le ML', async () => {
    const { POST } = await import('@/app/api/predict/route')
    const body = await (await POST(requete(corpsValide))).json()

    expect(body.contract).toMatchObject({ version: 'v-test', degraded: false })
  })

  // ── Indisponibilité ML ──────────────────────────────────────────────────
  it('renvoie 504 sur timeout ML', async () => {
    mockML.callMLPredict.mockResolvedValue({
      ok: false, timedOut: true, error: 'timeout', retryable: true, attempts: 3,
    })

    const { POST } = await import('@/app/api/predict/route')
    expect((await POST(requete(corpsValide))).status).toBe(504)
  })

  it('renvoie 503 si le service ML est inaccessible', async () => {
    mockML.callMLPredict.mockResolvedValue({
      ok: false, timedOut: false, error: 'ECONNREFUSED', retryable: true, attempts: 3,
    })

    const { POST } = await import('@/app/api/predict/route')
    expect((await POST(requete(corpsValide))).status).toBe(503)
  })
})
