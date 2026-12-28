// Règles de retour par catégorie, appliquées à la soumission sur le canal
// unique POST /api/v1/returns — par clé API (formulaire de la boutique) et par
// jeton de session (page hébergée). La catégorie est déterminée une seule fois
// et sert à la politique, à l'enregistrement et au ML.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mockFindUnique     = vi.fn()
const mockSessionUpdate  = vi.fn()
const mockValidateApiKey = vi.fn()
const mockCheckRateLimit = vi.fn()
const mockIngestClaim    = vi.fn()

vi.mock('@/lib/prisma', () => ({
  prisma: {
    returnSession: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      update:     (...args: unknown[]) => mockSessionUpdate(...args),
    },
  },
}))
vi.mock('@/lib/api-key-auth', () => ({
  validateApiKey: (...args: unknown[]) => mockValidateApiKey(...args),
}))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}))
vi.mock('@/lib/services/claim-ingestion', () => ({
  ingestClaim: (...args: unknown[]) => mockIngestClaim(...args),
}))
// Payload ML renvoyé tel quel : on y lit la catégorie transmise au modèle.
vi.mock('@/lib/services/ml', () => ({
  buildMLPayload: (input: Record<string, unknown>) => input,
}))
vi.mock('@/lib/telegram/links', () => ({ createClaimLinkUrl: vi.fn().mockResolvedValue(null) }))
// Marchand sans intégration livraison : vérification du colis sautée, aucun
// téléphone exigé. Règles couvertes par __tests__/lib/delivery/*.
vi.mock('@/lib/delivery/claim-verification', () => ({
  verifyClaimShipment: vi.fn().mockResolvedValue({ outcome: 'skipped' }),
}))
vi.mock('@/lib/delivery/customer-phone', () => ({ customerPhoneBlock: vi.fn().mockResolvedValue(null) }))
vi.mock('@/lib/logger', () => ({
  log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))

// Commande récente : le délai de retour n'interfère jamais avec la catégorie.
const RECENT = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)

const POLICY = {
  maxClaimDays:            30,
  acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
  exchangeOnlyCategories:  ['Shoes'],
  nonRefundableCategories: ['Food'],
}

const vendor = {
  id:               'v_1',
  companyName:      'Caba Store',
  website:          null,
  status:           'APPROVED',
  vendorCategories: [] as string[],
  returnPolicy:     null as Record<string, unknown> | null,
}

const keyRecord = { id: 'k_1', key: 'hash', vendorId: 'v_1', vendor }

function makeSession() {
  return {
    id: 's_1', token: 'ret_abc', orderId: 'CMD-1', customerId: null,
    customerName: 'Ahmed Benali', customerEmail: 'ahmed@exemple.com', customerPhone: '0555123456',
    customerWilaya: null, customerAge: null, customerGender: null,
    paymentMethod: null, shippingMethod: null, shippingCost: null,
    productName: 'Nike Air Max', orderDate: RECENT, shopName: 'Caba Store',
    productPrice: 5000, productQuantity: 1, orderTotal: 5500,
    expiresAt: new Date(Date.now() + 86_400_000), usedAt: null,
    vendorId: 'k_1', vendor: { id: 'k_1', vendorId: 'v_1', isActive: true, partnerAppId: null, partnerApp: null, vendor },
  }
}

const MERCHANT_ANSWERS: Record<string, unknown> = {
  order_id:           'ord_1',
  customer_id:        'CUST-1024',
  customer_name:      'Ahmed Benali',
  customer_email:     'ahmed@exemple.com',
  customer_phone:     '0555123456',
  customer_wilaya:    'Alger',
  product_name:       'Nike Air Max',
  payment_method:     'Cash on Delivery',
  shipping_method:    'Livraison à domicile',
  shipping_cost:      500,
  order_date:         RECENT,
  reason:             'Produit défectueux',
  desired_resolution: 'REFUND',
  description:        'Le produit est tombé en panne dès le premier usage.',
  data_consent:       true,
}

// Ce que la page hébergée envoie : les seuls champs `source: 'customer'`.
const CLIENT_ANSWERS: Record<string, unknown> = {
  reason:             'Produit défectueux',
  desired_resolution: 'REFUND',
  description:        'Semelle décollée à la réception.',
}

type Channel = {
  name:   string
  submit: (answers: Record<string, unknown>) => Promise<Response>
  base:   Record<string, unknown>
}

async function post(body: Record<string, unknown>, headers: Record<string, string>) {
  const { POST } = await import('@/app/api/v1/returns/route')
  return POST(new NextRequest('http://localhost:3000/api/v1/returns', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body:    JSON.stringify(body),
  }))
}

const CHANNELS: Channel[] = [
  {
    name:   'clé API',
    base:   MERCHANT_ANSWERS,
    submit: (answers) => post(
      { orderId: 'ord_1', productId: 'prod_1', answers },
      { authorization: 'Bearer cle-valide' },
    ),
  },
  {
    name:   'page hébergée',
    base:   CLIENT_ANSWERS,
    submit: (answers) => post({ data_consent: true, answers }, { 'x-return-token': 'ret_abc' }),
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  vendor.vendorCategories = []
  vendor.returnPolicy     = { ...POLICY }
  mockValidateApiKey.mockResolvedValue({ ok: true, keyRecord })
  mockCheckRateLimit.mockResolvedValue(true)
  mockSessionUpdate.mockResolvedValue({})
  mockFindUnique.mockResolvedValue(makeSession())
  mockIngestClaim.mockResolvedValue({
    ok: true,
    claim: {
      id: 'claim_1', status: 'PENDING', type: 'EXCHANGE', createdAt: new Date(),
      aiDecision: null, fraudScore: 0, autoApproved: false, autoRejected: false,
      policyRejected: false,
    },
    customerPastReturns: 0,
  })
})

const ingested = () => mockIngestClaim.mock.calls[0][0] as {
  type:            string
  prediction:      { productCategory: string | null }
  mlPayload:       { productCategory: string | null }
  policyViolation: { code: string } | null
}

describe.each(CHANNELS)('POST /api/v1/returns — catégories ($name)', ({ base, submit }) => {
  it('une seule catégorie : prise automatiquement, la valeur envoyée est ignorée', async () => {
    vendor.vendorCategories = ['Clothing']

    const res = await submit({ ...base, product_category: 'Food' })

    expect(res.status).toBe(201)
    expect(ingested().prediction.productCategory).toBe('Clothing')
    expect(ingested().mlPayload.productCategory).toBe('Clothing')
    expect(ingested().policyViolation).toBeNull()
  })

  it('une seule catégorie en échange uniquement : la règle s’applique sans champ', async () => {
    vendor.vendorCategories = ['Shoes']

    const res = await submit({ ...base, desired_resolution: 'REFUND' })

    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('EXCHANGE_ONLY_CATEGORY')
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('plusieurs catégories : catégorie manquante refusée', async () => {
    vendor.vendorCategories = ['Shoes', 'Clothing']

    const res = await submit({ ...base })

    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('product_category')
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('plusieurs catégories : catégorie étrangère au marchand refusée', async () => {
    vendor.vendorCategories = ['Shoes', 'Clothing']

    const res = await submit({ ...base, product_category: 'Books' })

    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('product_category')
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('plusieurs catégories : la catégorie choisie sert à l’enregistrement et au ML', async () => {
    vendor.vendorCategories = ['Shoes', 'Clothing']

    const res = await submit({ ...base, product_category: 'Clothing', desired_resolution: 'REFUND' })

    expect(res.status).toBe(201)
    expect(ingested().type).toBe('REFUND')
    expect(ingested().prediction.productCategory).toBe('Clothing')
    expect(ingested().mlPayload.productCategory).toBe('Clothing')
  })

  it('échange uniquement + remboursement : refusé sans créer de réclamation, puis réessai en échange accepté', async () => {
    vendor.vendorCategories = ['Shoes', 'Clothing']

    const refused = await submit({ ...base, product_category: 'Shoes', desired_resolution: 'REFUND' })

    expect(refused.status).toBe(422)
    const body = await refused.json()
    expect(body.code).toBe('EXCHANGE_ONLY_CATEGORY')
    expect(body.error).toContain('« Chaussures »')
    expect(mockIngestClaim).not.toHaveBeenCalled()
    // Le jeton de la page hébergée reste valable pour le réessai.
    expect(mockSessionUpdate).not.toHaveBeenCalled()

    const retried = await submit({ ...base, product_category: 'Shoes', desired_resolution: 'EXCHANGE' })

    expect(retried.status).toBe(201)
    expect(mockIngestClaim).toHaveBeenCalledTimes(1)
    // Jamais converti en silence : le type enregistré est celui choisi.
    expect(ingested().type).toBe('EXCHANGE')
    expect(ingested().prediction.productCategory).toBe('Shoes')
    expect(ingested().policyViolation).toBeNull()
  })

  it('aucun retour : refusé quelle que soit la résolution, message en français', async () => {
    vendor.vendorCategories = ['Food', 'Clothing']

    await submit({ ...base, product_category: 'Food', desired_resolution: 'EXCHANGE' })

    // Violation définitive : la réclamation est enregistrée refusée (dataset ML).
    // Le statut HTTP dépend du canal : voir le bloc suivant.
    expect(mockIngestClaim).toHaveBeenCalledTimes(1)
    expect(ingested().policyViolation).toMatchObject({ code: 'NON_REFUNDABLE_CATEGORY' })
    expect((ingested().policyViolation as unknown as { message: string }).message)
      .toContain('« Alimentation »')
  })

  it('aucune catégorie (ancien compte) : pas de règle par catégorie, comportement inchangé', async () => {
    vendor.vendorCategories = []

    const res = await submit({ ...base, desired_resolution: 'REFUND' })

    expect(res.status).toBe(201)
    expect(ingested().policyViolation).toBeNull()
    expect(ingested().prediction.productCategory).toBeNull()
  })
})

describe('POST /api/v1/returns — aucun retour, réponse selon le canal', () => {
  it('boutique : 422 NON_REFUNDABLE_CATEGORY', async () => {
    vendor.vendorCategories = ['Food', 'Clothing']
    const res = await CHANNELS[0].submit({ ...MERCHANT_ANSWERS, product_category: 'Food' })
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('NON_REFUNDABLE_CATEGORY')
  })

  it('page hébergée : demande enregistrée refusée, client notifié', async () => {
    vendor.vendorCategories = ['Food', 'Clothing']
    const res = await CHANNELS[1].submit({ ...CLIENT_ANSWERS, product_category: 'Food' })
    expect(res.status).toBe(201)
    expect(ingested().policyViolation).toMatchObject({ code: 'NON_REFUNDABLE_CATEGORY', notify: true })
  })
})
