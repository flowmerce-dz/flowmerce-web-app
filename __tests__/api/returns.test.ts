import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mockValidateApiKey = vi.fn()
const mockCheckRateLimit = vi.fn()
const mockIngestClaim    = vi.fn()

vi.mock('@/lib/api-key-auth', () => ({
  validateApiKey: (...args: unknown[]) => mockValidateApiKey(...args),
}))

// La route résout aussi les jetons de session (usage page hébergée) : son
// graphe d'import touche Prisma même quand seule la clé API est exercée ici.
vi.mock('@/lib/prisma', () => ({
  prisma: { returnSession: { findUnique: vi.fn(), update: vi.fn() } },
}))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}))

vi.mock('@/lib/services/claim-ingestion', () => ({
  ingestClaim: (...args: unknown[]) => mockIngestClaim(...args),
}))

// Marchand sans intégration livraison : la vérification du colis est sautée
// (cas couvert par __tests__/lib/delivery/claim-verification.test.ts) et la
// soumission doit se dérouler exactement comme avant.
const { mockVerifyShipment } = vi.hoisted(() => ({ mockVerifyShipment: vi.fn() }))
vi.mock('@/lib/delivery/claim-verification', () => ({ verifyClaimShipment: mockVerifyShipment }))
// Téléphone exigé par le transporteur : jamais ici (sans intégration livraison).
// Règle couverte par __tests__/lib/delivery/customer-phone.test.ts.
vi.mock('@/lib/delivery/customer-phone', () => ({ customerPhoneBlock: vi.fn().mockResolvedValue(null) }))

vi.mock('@/lib/services/ml', () => ({
  buildMLPayload: () => ({}),
}))

const { mockClaimLink } = vi.hoisted(() => ({ mockClaimLink: vi.fn() }))
vi.mock('@/lib/telegram/links', () => ({ createClaimLinkUrl: mockClaimLink }))
vi.mock('@/lib/logger', () => ({
  log: { info: vi.fn(), error: vi.fn() },
}))

const vendor = {
  id:          'v_1',
  companyName: 'Caba Store',
  website:     'https://caba.example.com',
  status:      'APPROVED',
  returnPolicy: null as Record<string, unknown> | null,
}

const keyRecord = {
  id:       'k_1',
  key:      'hash',
  vendorId: 'v_1',
  vendor,
}

function authOk() {
  mockValidateApiKey.mockResolvedValue({ ok: true, keyRecord })
}

function authFail() {
  mockValidateApiKey.mockResolvedValue({
    ok:       false,
    response: NextResponse.json({ error: 'Clé API invalide ou révoquée' }, { status: 401 }),
  })
}

const VALID_ANSWERS: Record<string, unknown> = {
  order_id:          'ord_1',
  customer_id:       'CUST-1024',
  customer_name:     'Ahmed Benali',
  customer_email:    'ahmed@exemple.com',
  customer_phone:    '0555123456',
  customer_wilaya:   'Alger',
  product_name:      'Nike Air Max',
  payment_method:    'Cash on Delivery',
  shipping_method:   'Livraison à domicile',
  shipping_cost:     500,
  order_date:        '2026-07-01',
  reason:            'Produit défectueux',
  desired_resolution: 'REFUND',
  description:       'Le produit est tombé en panne dès le premier usage.',
  // Section `consent` du formulaire : la boutique la rend comme les autres et
  // renvoie la case cochée par son client. Sans elle, la soumission est refusée.
  data_consent:      true,
}

function validBody(overrides: Record<string, unknown> = {}) {
  return { orderId: 'ord_1', productId: 'prod_1', answers: VALID_ANSWERS, ...overrides }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockVerifyShipment.mockResolvedValue({ outcome: 'skipped' })
  vendor.returnPolicy = null
  mockCheckRateLimit.mockResolvedValue(true)
  mockClaimLink.mockResolvedValue(null)
  mockIngestClaim.mockResolvedValue({
    ok: true,
    claim: {
      id: 'claim_1', status: 'PENDING', type: 'REFUND', createdAt: new Date(),
      aiDecision: null, fraudScore: 0, autoApproved: false, autoRejected: false,
    },
    customerPastReturns: 0,
  })
})

async function callPost(body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import('@/app/api/v1/returns/route')
  const req = new NextRequest('http://localhost:3000/api/v1/returns', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body:    JSON.stringify(body),
  })
  return POST(req)
}

describe('POST /api/v1/returns', () => {
  it('rejette une clé API invalide avec 401', async () => {
    authFail()

    const res = await callPost(validBody(), { authorization: 'Bearer cle-invalide' })

    expect(res.status).toBe(401)
    expect(mockValidateApiKey).toHaveBeenCalledWith('cle-invalide')
  })

  it('accepte la clé via l\'en-tête x-api-key', async () => {
    authOk()

    const res = await callPost(validBody(), { 'x-api-key': 'cle-x' })

    expect(res.status).toBe(201)
    expect(mockValidateApiKey).toHaveBeenCalledWith('cle-x')
  })

  it('rejette un body sans orderId/productId avec 400', async () => {
    authOk()

    const res = await callPost({ answers: VALID_ANSWERS })

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('orderId')
  })

  it('rejette un champ answers invalide avec 400', async () => {
    authOk()

    const res = await callPost({ orderId: 'ord_1', productId: 'prod_1', answers: 'nope' })

    expect(res.status).toBe(400)
  })

  it('valide les réponses contre le formulaire : champ requis manquant', async () => {
    authOk()

    const withoutEmail = { ...VALID_ANSWERS }
    delete withoutEmail.customer_email
    const res = await callPost(validBody({ answers: withoutEmail }))

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('customer_email')
  })

  it('valide les réponses contre le formulaire : option de select invalide', async () => {
    authOk()

    const res = await callPost(validBody({
      answers: { ...VALID_ANSWERS, desired_resolution: 'VOYAGE' },
    }))

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('desired_resolution')
  })

  it('rejette une raison hors options du formulaire', async () => {
    authOk()

    const res = await callPost(validBody({
      answers: { ...VALID_ANSWERS, reason: 'DEFECTIVE' },
    }))

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('reason')
  })

  // Les champs boutique ne sont plus dans `sections`, mais la plateforme les
  // transmet toujours depuis ses données de commande : leur définition doit
  // continuer de les valider dès qu'une valeur arrive.
  it('valide les champs boutique transmis par la plateforme', async () => {
    authOk()

    const res = await callPost(validBody({
      answers: { ...VALID_ANSWERS, payment_method: 'Bitcoin' },
    }))

    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('payment_method')
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('rejette des frais de livraison négatifs', async () => {
    authOk()

    const res = await callPost(validBody({
      answers: { ...VALID_ANSWERS, shipping_cost: -5 },
    }))

    expect(res.status).toBe(400)
    expect(mockIngestClaim).not.toHaveBeenCalled()
  })

  it('rejette un email invalide', async () => {
    authOk()

    const res = await callPost(validBody({
      answers: { ...VALID_ANSWERS, customer_email: 'pas-un-email' },
    }))

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Email invalide')
  })

  it('rejette le contenu HTML', async () => {
    authOk()

    const res = await callPost(validBody({
      answers: { ...VALID_ANSWERS, customer_name: '<script>alert(1)</script>' },
    }))

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('HTML')
  })

  it('applique le rate limit par IP+order (429)', async () => {
    authOk()
    mockCheckRateLimit.mockResolvedValueOnce(false)

    const res = await callPost(validBody())

    expect(res.status).toBe(429)
    expect(mockCheckRateLimit).toHaveBeenCalledWith('unknown:ord_1')
  })

  it('renvoie 422 quand la policy refuse (délai dépassé)', async () => {
    authOk()
    vendor.returnPolicy = {
      maxClaimDays:            7,
      acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
      nonRefundableCategories: [],
      exchangeOnlyCategories:  [],
    }

    const res = await callPost(validBody({
      answers: { ...VALID_ANSWERS, order_date: '2020-01-01' },
    }))

    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.code).toBe('DELAY_EXCEEDED')
  })

  // Alignement : la réponse reste identique pour la plateforme cliente, mais
  // les violations définitives sont enregistrées pour le dataset ML.
  describe('enregistrement des violations de policy', () => {
    const POLICY = {
      maxClaimDays:            7,
      acceptedTypes:           ['EXCHANGE', 'REFUND', 'REPAIR'],
      nonRefundableCategories: [] as string[],
      exchangeOnlyCategories:  [] as string[],
    }

    it('enregistre une violation définitive sans changer la réponse', async () => {
      authOk()
      vendor.returnPolicy = { ...POLICY }

      const res = await callPost(validBody({
        answers: { ...VALID_ANSWERS, order_date: '2020-01-01' },
      }))

      expect(res.status).toBe(422)
      expect((await res.json()).code).toBe('DELAY_EXCEEDED')

      // La réclamation part bien en base, refusée et sans mail au client.
      expect(mockIngestClaim).toHaveBeenCalledWith(expect.objectContaining({
        policyViolation: { code: 'DELAY_EXCEEDED', message: expect.any(String), notify: false },
      }))
    })

    it("n'enregistre rien quand la résolution demandée n'est pas acceptée", async () => {
      authOk()
      // Sur cette route, une résolution non acceptée est arrêtée encore plus
      // tôt : le formulaire ne propose que les types de la policy, donc la
      // validation des réponses répond 400 avant checkReturnPolicy.
      // Ce qui compte ici : rien n'est créé, le réessai en EXCHANGE avec le
      // même order_id reste possible.
      vendor.returnPolicy = { ...POLICY, acceptedTypes: ['EXCHANGE'] }

      const res = await callPost(validBody({
        answers: { ...VALID_ANSWERS, desired_resolution: 'REFUND' },
      }))

      expect(res.status).toBe(400)
      expect(mockIngestClaim).not.toHaveBeenCalled()
    })

    it('renvoie la raison métier, pas 409, si la réclamation refusée existe déjà', async () => {
      authOk()
      vendor.returnPolicy = { ...POLICY }
      mockIngestClaim.mockResolvedValue({ ok: false, code: 'DUPLICATE_CLAIM' })

      const res = await callPost(validBody({
        answers: { ...VALID_ANSWERS, order_date: '2020-01-01' },
      }))

      expect(res.status).toBe(422)
      expect((await res.json()).code).toBe('DELAY_EXCEEDED')
    })
  })

  it('renvoie 409 si un claim existe déjà pour la commande', async () => {
    authOk()
    mockIngestClaim.mockResolvedValue({ ok: false, code: 'DUPLICATE_CLAIM' })

    const res = await callPost(validBody())

    expect(res.status).toBe(409)
  })

  it('crée le claim et retourne { claim_id, status } en 201', async () => {
    authOk()

    const res = await callPost(validBody())

    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ success: true, claim_id: 'claim_1', status: 'PENDING' })

    expect(mockIngestClaim).toHaveBeenCalledWith(expect.objectContaining({
      orderId:      'ord_1',
      customerId:   'CUST-1024',
      customerName: 'Ahmed Benali',
      customerEmail: 'ahmed@exemple.com',
      type:         'REFUND',
      source:       'API',
      productName:  'Nike Air Max',
      prediction:   expect.objectContaining({
        customerWilaya: 'Alger',
        paymentMethod:  'Cash on Delivery',
      }),
    }))
  })

  // ── N° de suivi du colis d'origine (champ boutique facultatif) ─────────────
  describe('tracking_number', () => {
    it('transmis à la vérification du colis d’origine, sans espaces', async () => {
      authOk()
      const res = await callPost(validBody({ answers: { ...VALID_ANSWERS, tracking_number: ' ECQFLD2103047673 ' } }))
      expect(res.status).toBe(201)
      expect(mockVerifyShipment).toHaveBeenCalledWith(expect.objectContaining({ orderId: 'ord_1', trackingNumber: 'ECQFLD2103047673' }))
    })

    it('date de commande transmise à la vérification (fenêtre de recherche)', async () => {
      authOk()
      expect((await callPost(validBody())).status).toBe(201)
      expect(mockVerifyShipment).toHaveBeenCalledWith(expect.objectContaining({ orderDate: new Date('2026-07-01') }))
    })

    it('date de commande absente : null', async () => {
      authOk()
      expect((await callPost(validBody({ answers: { ...VALID_ANSWERS, order_date: '' } }))).status).toBe(201)
      expect(mockVerifyShipment).toHaveBeenCalledWith(expect.objectContaining({ orderDate: null }))
    })

    it('absent : null (recherche par n° de commande)', async () => {
      authOk()
      expect((await callPost(validBody())).status).toBe(201)
      expect(mockVerifyShipment).toHaveBeenCalledWith(expect.objectContaining({ trackingNumber: null }))
    })

    it('trop long ou HTML : 400, rien n’est créé', async () => {
      authOk()
      expect((await callPost(validBody({ answers: { ...VALID_ANSWERS, tracking_number: 'E'.repeat(101) } }))).status).toBe(400)
      expect((await callPost(validBody({ answers: { ...VALID_ANSWERS, tracking_number: '<b>ECQ1</b>' } }))).status).toBe(400)
      expect(mockIngestClaim).not.toHaveBeenCalled()
      expect(mockVerifyShipment).not.toHaveBeenCalled()
    })
  })

  // ── Société de livraison : propre au formulaire hébergé ─────────────────────
  describe('delivery_carrier (hors contrat de l’API boutique)', () => {
    it('ignoré pour l’API boutique, à la racine comme dans answers', async () => {
      authOk()
      const body = validBody({ delivery_carrier: 'MDM', answers: { ...VALID_ANSWERS, delivery_carrier: 'MDM' } })
      expect((await callPost(body)).status).toBe(201)
      expect(mockVerifyShipment).toHaveBeenCalledWith(expect.objectContaining({ carrierHint: null }))
    })
  })

  // ── Consentement au traitement des données ─────────────────────────────────
  // Même règle que sur le portail hébergé : la boutique rend la section
  // `consent` du formulaire et transmet la réponse de son client.
  describe('consentement', () => {
    it('horodate le consentement transmis dans answers', async () => {
      authOk()

      const res = await callPost(validBody())

      expect(res.status).toBe(201)
      expect(mockIngestClaim).toHaveBeenCalledWith(expect.objectContaining({
        dataConsentAt: expect.any(Date),
      }))
    })

    it('refuse une soumission sans consentement', async () => {
      authOk()
      const withoutConsent = { ...VALID_ANSWERS }
      delete withoutConsent.data_consent

      const res = await callPost(validBody({ answers: withoutConsent }))

      expect(res.status).toBe(400)
      expect((await res.json()).code).toBe('CONSENT_REQUIRED')
      expect(mockIngestClaim).not.toHaveBeenCalled()
    })

    it('refuse une case décochée', async () => {
      authOk()

      const res = await callPost(
        validBody({ answers: { ...VALID_ANSWERS, data_consent: false } }),
      )

      expect(res.status).toBe(400)
      expect(mockIngestClaim).not.toHaveBeenCalled()
    })

    // Ancien formulaire : le champ n'existe pas chez lui, rien ne doit changer.
    it('sans data_training_consent : accepté, sans accord d’entraînement', async () => {
      authOk()
      const res = await callPost(validBody())

      expect(res.status).toBe(201)
      expect(mockIngestClaim).toHaveBeenCalledWith(expect.objectContaining({
        dataConsentAt: expect.any(Date), dataTrainingConsentAt: null,
      }))
    })

    it.each([
      ['dans answers',  { answers: { ...VALID_ANSWERS, data_training_consent: true } }],
      ['à la racine',   { data_training_consent: true }],
    ])('les deux accords (%s) : date d’entraînement enregistrée', async (_label, overrides) => {
      authOk()
      const res = await callPost(validBody(overrides))

      expect(res.status).toBe(201)
      expect(mockIngestClaim).toHaveBeenCalledWith(expect.objectContaining({
        dataConsentAt: expect.any(Date), dataTrainingConsentAt: expect.any(Date),
      }))
    })

    it.each([false, null, 'true', 'on', 1, {}, []])(
      'data_training_consent = %j : pas d’accord, demande acceptée quand même',
      async (value) => {
        authOk()
        const res = await callPost(validBody({ answers: { ...VALID_ANSWERS, data_training_consent: value } }))

        expect(res.status).toBe(201)
        expect(mockIngestClaim).toHaveBeenCalledWith(expect.objectContaining({ dataTrainingConsentAt: null }))
      },
    )

    it('l’accord d’entraînement ne remplace pas l’accord obligatoire', async () => {
      authOk()
      const res = await callPost(
        validBody({ answers: { ...VALID_ANSWERS, data_consent: false, data_training_consent: true } }),
      )

      expect(res.status).toBe(400)
      expect((await res.json()).code).toBe('CONSENT_REQUIRED')
      expect(mockIngestClaim).not.toHaveBeenCalled()
    })

    // Une intégration qui ne boucle pas sur `sections` peut aussi le donner à
    // la racine, comme le fait le portail avec son propre bloc explicatif.
    it('accepte aussi le consentement à la racine du body', async () => {
      authOk()
      const withoutConsent = { ...VALID_ANSWERS }
      delete withoutConsent.data_consent

      const res = await callPost(
        validBody({ answers: withoutConsent, data_consent: true }),
      )

      expect(res.status).toBe(201)
    })
  })
})

describe('POST /api/v1/returns — lien « Suivre sur Telegram »', () => {
  it('201 : lien de CETTE réclamation transmis à la boutique pour son écran de confirmation', async () => {
    authOk()
    mockClaimLink.mockResolvedValueOnce('https://t.me/FlowmerceRetoursBot?start=fmg_abc')
    const res  = await callPost(validBody())
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(body).toMatchObject({ claim_id: 'claim_1', telegramUrl: 'https://t.me/FlowmerceRetoursBot?start=fmg_abc' })
    expect(mockClaimLink).toHaveBeenCalledWith('claim_1')
  })

  it.each([['autoApproved'], ['autoRejected']])(
    'décision automatique déjà prise (%s) : lien Telegram proposé quand même',
    async (flag) => {
      authOk()
      mockIngestClaim.mockResolvedValueOnce({
        ok: true,
        claim: {
          id: 'claim_1', status: flag === 'autoApproved' ? 'APPROVED' : 'REJECTED', type: 'REFUND', createdAt: new Date(),
          aiDecision: 'Refund', fraudScore: 0, autoApproved: flag === 'autoApproved', autoRejected: flag === 'autoRejected',
        },
        customerPastReturns: 0,
      })
      mockClaimLink.mockResolvedValueOnce('https://t.me/FlowmerceRetoursBot?start=fmg_abc')
      const res = await callPost(validBody())
      expect(res.status).toBe(201)
      expect(await res.json()).toMatchObject({ telegramUrl: 'https://t.me/FlowmerceRetoursBot?start=fmg_abc' })
      expect(mockClaimLink).toHaveBeenCalledWith('claim_1')
    },
  )

  it('Telegram non configuré : aucun champ telegramUrl', async () => {
    authOk()
    const res = await callPost(validBody())
    expect(res.status).toBe(201)
    expect(await res.json()).not.toHaveProperty('telegramUrl')
  })

  it('création du lien en échec : la réclamation reste acceptée, sans lien', async () => {
    authOk()
    mockClaimLink.mockRejectedValueOnce(new Error('db'))
    const res = await callPost(validBody())
    expect(res.status).toBe(201)
    expect(await res.json()).not.toHaveProperty('telegramUrl')
  })
})
