// POST /api/v1/returns avec un marchand connecté à ZR Express.
//
// Chaîne réelle : route → résolution du contexte → submitReturn → vérification
// du colis → client ZR. Seuls sont simulés : ZR (faux serveur derrière
// `fetch`, aucun appel réseau), la lecture des identifiants chiffrés, la base
// (ingestClaim) et les services annexes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeZr, parcel, FAKE_SECRET, FAKE_TENANT } from '../lib/delivery/fake-zr'

const {
  mockValidateApiKey, mockCheckRateLimit, mockIngestClaim, mockCreds, mockMarkUnverified,
  mockSessionFind, mockSessionUpdate,
} = vi.hoisted(() => ({
  mockValidateApiKey: vi.fn(),
  mockCheckRateLimit: vi.fn(),
  mockIngestClaim:    vi.fn(),
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockSessionFind:    vi.fn(),
  mockSessionUpdate:  vi.fn(),
}))

vi.mock('@/lib/api-key-auth', () => ({ validateApiKey: mockValidateApiKey }))
vi.mock('@/lib/prisma', () => ({
  prisma: { returnSession: { findUnique: mockSessionFind, update: mockSessionUpdate } },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mockCheckRateLimit }))
vi.mock('@/lib/services/claim-ingestion', () => ({ ingestClaim: mockIngestClaim }))
vi.mock('@/lib/services/ml', () => ({ buildMLPayload: (i: Record<string, unknown>) => i }))
vi.mock('@/lib/telegram/links', () => ({ createClaimLinkUrl: vi.fn().mockResolvedValue(null) }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: mockMarkUnverified }))

const ORDER = 'ALM-2026-000250'
const DAY = 86_400_000

const vendor = {
  id:           'v_1',
  companyName:  'Caba Store',
  website:      null,
  status:       'APPROVED',
  returnPolicy: null as Record<string, unknown> | null,
}
const keyRecord = { id: 'k_1', key: 'hash', vendorId: 'v_1', vendor }

const ANSWERS: Record<string, unknown> = {
  order_id:           ORDER,
  customer_name:      'Ahmed Benali',
  customer_email:     'ahmed@exemple.com',
  customer_phone:     '0555 12 34 56',
  product_name:       'Nike Air Max',
  order_date:         '2026-11-20',
  reason:             'Produit défectueux',
  desired_resolution: 'EXCHANGE',
  data_consent:       true,
}

let zr: ReturnType<typeof createFakeZr>

const created = (id = 'claim_1') => ({
  ok: true,
  claim: {
    id, status: 'PENDING', type: 'EXCHANGE', createdAt: new Date(),
    aiDecision: null, fraudScore: 0, autoApproved: false, autoRejected: false, policyRejected: false,
  },
  customerPastReturns: 0,
})

beforeEach(() => {
  vi.clearAllMocks()
  zr = createFakeZr()
  vi.stubGlobal('fetch', vi.fn(zr.fetch))
  vendor.returnPolicy = null
  mockValidateApiKey.mockResolvedValue({ ok: true, keyRecord })
  mockCheckRateLimit.mockResolvedValue(true)
  // Marchand connecté à ZR seulement : tous les transporteurs connectés sont
  // interrogés (lib/delivery/carrier-search), les autres ne le sont pas ici.
  mockCreds.mockImplementation(async (_v: string, provider: string) =>
    provider === 'ZR_EXPRESS'
      ? { ok: true, credentials: { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT } }
      : { ok: false, reason: 'not_connected' })
  mockMarkUnverified.mockResolvedValue(undefined)
  mockSessionUpdate.mockResolvedValue({})
  mockIngestClaim.mockResolvedValue(created())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function post(body: Record<string, unknown>, headers: Record<string, string> = { authorization: 'Bearer flk_test' }) {
  const { POST } = await import('@/app/api/v1/returns/route')
  return POST(new NextRequest('http://localhost:3000/api/v1/returns', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body:    JSON.stringify(body),
  }))
}

const merchant = (answers: Record<string, unknown> = {}) =>
  post({ orderId: ORDER, productId: 'prod_1', answers: { ...ANSWERS, ...answers } })

const ingested = () => mockIngestClaim.mock.calls[0][0]

describe('POST /api/v1/returns — marchand connecté à ZR Express', () => {
  it('1. colis livré, produit et téléphone conformes → 201, VERIFIED', async () => {
    const p = parcel({ externalId: ORDER })
    zr.parcels.push(p)

    const res = await merchant()
    expect(res.status).toBe(201)
    expect(ingested().shipment).toMatchObject({
      provider:           'ZR_EXPRESS',
      externalParcelId:   p.id,
      trackingNumber:     p.trackingNumber,
      externalOrderId:    ORDER,
      matchedProductSku:  'NK-AM-42',
      verificationStatus: 'VERIFIED',
      flags:              [],
    })
    // Recherche sur le n° de commande de la réclamation.
    expect(zr.calls[0].body).toMatchObject({ advancedFilter: { value: ORDER } })
  })

  it('2. colis introuvable → 201, PARCEL_NOT_FOUND', async () => {
    const res = await merchant()
    expect(res.status).toBe(201)
    expect(ingested().shipment).toMatchObject({ verificationStatus: 'PARCEL_NOT_FOUND' })
  })

  it('3. colis pas encore livré → 422 avec le message, rien n’est créé', async () => {
    zr.parcels.push(parcel({ externalId: ORDER, deliveredAt: null }))
    const res = await merchant()
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: "Votre colis n'a pas encore été livré.",
      code:  'PARCEL_NOT_DELIVERED',
    })
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('4. colis retourné → 422 avec le message, rien n’est créé', async () => {
    zr.parcels.push(parcel({ externalId: ORDER, markedAsReturnAt: '2026-12-03T08:00:00Z' }))
    const res = await merchant()
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: "Ce colis n'a pas été livré.", code: 'PARCEL_RETURNED' })
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('5. téléphone différent → 201, PHONE_MISMATCH', async () => {
    zr.parcels.push(parcel({ externalId: ORDER }))
    expect((await merchant({ customer_phone: '0770 11 22 33' })).status).toBe(201)
    expect(ingested().shipment.flags).toEqual(['PHONE_MISMATCH'])
  })

  it('6. produit non rapproché → 201, PRODUCT_NOT_MATCHED', async () => {
    zr.parcels.push(parcel({
      externalId: ORDER,
      orderedProducts: [
        { productId: '1', productName: 'Robe',  productSku: 'SKU-A', quantity: 1 },
        { productId: '2', productName: 'Sac',   productSku: 'SKU-B', quantity: 1 },
      ],
    }))
    expect((await merchant()).status).toBe(201)
    expect(ingested().shipment).toMatchObject({ flags: ['PRODUCT_NOT_MATCHED'], matchedProductSku: null })
  })

  it('6. SKU transmis absent du colis → PRODUCT_NOT_MATCHED, pas de repli sur le produit unique', async () => {
    zr.parcels.push(parcel({ externalId: ORDER }))
    expect((await merchant({ product_sku: 'SKU-INCONNU' })).status).toBe(201)
    expect(ingested().shipment).toMatchObject({ flags: ['PRODUCT_NOT_MATCHED'], matchedProductSku: null })
  })

  it('7. même produit déjà réclamé → 409 avec le message produit', async () => {
    zr.parcels.push(parcel({ externalId: ORDER }))
    mockIngestClaim.mockResolvedValue({ ok: false, code: 'DUPLICATE_CLAIM', scope: 'product' })
    const res = await merchant()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'Une réclamation existe déjà pour ce produit.',
      code:  'DUPLICATE_PRODUCT_CLAIM',
    })
  })

  it('8. autre produit du même colis → les deux réclamations passent, même orderId sans suffixe', async () => {
    zr.parcels.push(parcel({
      externalId: ORDER,
      orderedProducts: [
        { productId: '1', productName: 'Robe', productSku: 'SKU-A', quantity: 1 },
        { productId: '2', productName: 'Sac',  productSku: 'SKU-B', quantity: 1 },
      ],
    }))
    mockIngestClaim.mockResolvedValueOnce(created('c1')).mockResolvedValueOnce(created('c2'))

    expect((await merchant({ product_name: 'Robe' })).status).toBe(201)
    expect((await merchant({ product_name: 'Sac', product_sku: 'SKU-B' })).status).toBe(201)

    const [first, second] = mockIngestClaim.mock.calls.map((c) => c[0])
    expect(first.orderId).toBe(ORDER)
    expect(second.orderId).toBe(ORDER)
    expect(first.shipment.matchedProductSku).toBe('SKU-A')
    expect(second.shipment.matchedProductSku).toBe('SKU-B')
  })

  it.each([
    ['timeout', { kind: 'hang' } as const],
    ['erreur réseau', { kind: 'network' } as const],
    ['429', { kind: 'status', status: 429 } as const],
    ['5xx', { kind: 'status', status: 503 } as const],
  ])('9. %s → 201, UNVERIFIED', async (label, failure) => {
    if (label === 'timeout') {
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(() =>
        AbortSignal.abort(new DOMException('délai', 'TimeoutError')))
    }
    zr.parcels.push(parcel({ externalId: ORDER }))
    zr.fail(failure)
    expect((await merchant()).status).toBe(201)
    expect(ingested().shipment).toMatchObject({ verificationStatus: 'UNVERIFIED' })
  })

  it('10. 401 → 201, UNVERIFIED, intégration à reconnecter', async () => {
    zr.fail({ kind: 'status', status: 401 })
    expect((await merchant()).status).toBe(201)
    expect(ingested().shipment).toMatchObject({ verificationStatus: 'UNVERIFIED' })
    expect(mockMarkUnverified).toHaveBeenCalledWith('v_1', 'ZR_EXPRESS')
  })

  describe('délai de retour', () => {
    beforeEach(() => {
      vendor.returnPolicy = {
        maxClaimDays:            14,
        acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
        nonRefundableCategories: [],
        exchangeOnlyCategories:  [],
      }
    })

    it('compté depuis deliveredAt : commande ancienne mais livraison récente → acceptée', async () => {
      const orderDate = new Date(Date.now() - 40 * DAY).toISOString().slice(0, 10)
      zr.parcels.push(parcel({ externalId: ORDER, deliveredAt: new Date(Date.now() - 3 * DAY).toISOString() }))

      const res = await merchant({ order_date: orderDate })
      expect(res.status).toBe(201)
      expect(ingested().policyViolation).toBeNull()
    })

    it('compté depuis deliveredAt : livraison trop ancienne → DELAY_EXCEEDED', async () => {
      const orderDate = new Date(Date.now() - 20 * DAY).toISOString().slice(0, 10)
      zr.parcels.push(parcel({ externalId: ORDER, deliveredAt: new Date(Date.now() - 18 * DAY).toISOString() }))

      const res = await merchant({ order_date: orderDate })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ code: 'DELAY_EXCEEDED', days_actual: 18 })
    })

    it('sans deliveredAt (colis introuvable) : date de commande déclarée, comme avant', async () => {
      const orderDate = new Date(Date.now() - 40 * DAY).toISOString().slice(0, 10)
      const res = await merchant({ order_date: orderDate })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ code: 'DELAY_EXCEEDED', days_actual: 40 })
    })
  })

  describe('portail hébergé : SKU de la session', () => {
    const session = (overrides: Record<string, unknown> = {}) => ({
      id: 's_1', token: 'ret_abc', orderId: ORDER, customerId: null,
      customerName: 'Ahmed Benali', customerEmail: 'ahmed@exemple.com', customerPhone: '+213555123456',
      customerWilaya: null, customerAge: null, customerGender: null, paymentMethod: null,
      shippingMethod: null, shippingCost: null, productName: 'Produit renommé par la boutique',
      productSku: 'SKU-B', orderDate: '2026-11-20', shopName: 'Caba Store', productPrice: null,
      productQuantity: null, orderTotal: null, expiresAt: new Date(Date.now() + DAY), usedAt: null,
      vendorId: 'k_1', vendor: { id: 'k_1', vendorId: 'v_1', isActive: true, partnerAppId: null, partnerApp: null, vendor },
      ...overrides,
    })
    const answers = { reason: 'Produit défectueux', desired_resolution: 'EXCHANGE' }

    beforeEach(() => {
      zr.parcels.push(parcel({
        externalId: ORDER,
        orderedProducts: [
          { productId: '1', productName: 'Robe', productSku: 'SKU-A', quantity: 1 },
          { productId: '2', productName: 'Sac',  productSku: 'SKU-B', quantity: 1 },
        ],
      }))
    })

    it('le product_sku de la session sert au rapprochement', async () => {
      mockSessionFind.mockResolvedValue(session())
      const res = await post({ answers, data_consent: true }, { 'x-return-token': 'ret_abc' })
      expect(res.status).toBe(201)
      expect(ingested().shipment).toMatchObject({ matchedProductSku: 'SKU-B', flags: [] })
    })

    it('le client final ne peut pas fournir de SKU lui-même', async () => {
      mockSessionFind.mockResolvedValue(session({ productSku: null }))
      const res = await post(
        { answers: { ...answers, product_sku: 'SKU-A' }, data_consent: true },
        { 'x-return-token': 'ret_abc' },
      )
      expect(res.status).toBe(201)
      expect(ingested().shipment).toMatchObject({ matchedProductSku: null, flags: ['PRODUCT_NOT_MATCHED'] })
    })

    it('colis pas livré : message affiché au client, lien non consommé', async () => {
      zr.parcels.length = 0
      zr.parcels.push(parcel({ externalId: ORDER, deliveredAt: null }))
      mockSessionFind.mockResolvedValue(session())
      const res = await post({ answers, data_consent: true }, { 'x-return-token': 'ret_abc' })
      expect(res.status).toBe(422)
      expect((await res.json()).error).toBe("Votre colis n'a pas encore été livré.")
      expect(mockSessionUpdate).not.toHaveBeenCalled()
    })

    describe('délai : date du transporteur et date de la boutique', () => {
      const ilYA = (jours: number) => new Date(Date.now() - jours * DAY)
      const violation = async (deliveredDaysAgo: number | null, announcedDaysAgo: number) => {
        vendor.returnPolicy = {
          maxClaimDays:            14,
          acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
          nonRefundableCategories: [],
          exchangeOnlyCategories:  [],
        }
        zr.parcels.length = 0
        if (deliveredDaysAgo !== null) {
          zr.parcels.push(parcel({ externalId: ORDER, deliveredAt: ilYA(deliveredDaysAgo).toISOString() }))
        }
        mockSessionFind.mockResolvedValue(session({
          orderDate: ilYA(30).toISOString().slice(0, 10), deliveryDate: ilYA(announcedDaysAgo),
        }))
        await post({ answers, data_consent: true }, { 'x-return-token': 'ret_abc' })
        // Les deux dates restent distinctes : celle de la boutique part telle quelle.
        expect(ingested().deliveryDate).toEqual(expect.any(Date))
        return ingested().policyViolation
      }

      it('deliveredAt récente, deliveryDate ancienne : acceptée', async () => {
        expect(await violation(3, 20)).toBeNull()
      })

      it('deliveredAt ancienne, deliveryDate récente : hors délai', async () => {
        expect(await violation(18, 3)).toMatchObject({ code: 'DELAY_EXCEEDED' })
      })

      it('sans deliveredAt : deliveryDate est utilisée', async () => {
        expect(await violation(null, 3)).toBeNull()
      })
    })
  })
})

describe('POST /api/v1/returns — marchand sans ZR', () => {
  it('aucun appel au transporteur, aucun colis transmis à l’ingestion', async () => {
    mockCreds.mockResolvedValue({ ok: false, reason: 'not_connected' })
    const res = await merchant()
    expect(res.status).toBe(201)
    expect(zr.calls).toHaveLength(0)
    expect(ingested().shipment).toBeNull()
  })

  it('doublon : message historique « pour cette commande »', async () => {
    mockCreds.mockResolvedValue({ ok: false, reason: 'not_connected' })
    mockIngestClaim.mockResolvedValue({ ok: false, code: 'DUPLICATE_CLAIM', scope: 'order' })
    const res = await merchant()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'Une demande de retour existe déjà pour cette commande.' })
  })
})
