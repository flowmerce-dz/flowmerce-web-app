import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeZr, parcel, FAKE_SECRET, FAKE_TENANT } from './fake-zr'

const { mockCreds, mockMarkUnverified, mockLog } = vi.hoisted(() => ({
  mockCreds:          vi.fn(),
  mockMarkUnverified: vi.fn(),
  mockLog:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: mockCreds }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: mockMarkUnverified }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))

import {
  matchProduct,
  normalizeProductName,
  phoneKey,
  phoneMatches,
  verifyClaimShipment,
  VERIFICATION_TIMEOUT_MS,
} from '@/lib/delivery/claim-verification'
import { parseZrDate } from '@/lib/delivery/zr-express/dates'

const ORDER = 'ALM-2026-000250'
let zr: ReturnType<typeof createFakeZr>

const input = (overrides: Partial<Parameters<typeof verifyClaimShipment>[0]> = {}) => ({
  vendorId:      'vendor-1',
  orderId:       ORDER,
  customerPhone: '0555 12 34 56',
  productSku:    null,
  productName:   'Nike Air Max',
  ...overrides,
})

const allLogged = () =>
  JSON.stringify([...mockLog.info.mock.calls, ...mockLog.warn.mock.calls, ...mockLog.error.mock.calls])

beforeEach(() => {
  vi.clearAllMocks()
  zr = createFakeZr()
  vi.stubGlobal('fetch', vi.fn(zr.fetch))
  // Marchand connecté à ZR seulement : tous les transporteurs connectés sont
  // interrogés (lib/delivery/carrier-search), les autres ne le sont pas ici.
  mockCreds.mockImplementation(async (_v: string, provider: string) =>
    provider === 'ZR_EXPRESS'
      ? { ok: true, credentials: { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT } }
      : { ok: false, reason: 'not_connected' })
  mockMarkUnverified.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// ── Comparaisons ─────────────────────────────────────────────────────────────

describe('comparaison des téléphones (9 derniers chiffres)', () => {
  it.each([
    ['+213555123456', '555123456'],
    ['0555 12 34 56', '555123456'],
    ['00213-555-12-34-56', '555123456'],
    ['(0)555.12.34.56', '555123456'],
    ['', null],
    ['pas de numéro', null],
    [null, null],
  ])('phoneKey(%j) = %j', (raw, key) => expect(phoneKey(raw)).toBe(key))

  it('conforme si l’un des trois numéros du colis correspond', () => {
    expect(phoneMatches('0555123456', ['+213661000000', '+213555123456', null])).toBe(true)
    expect(phoneMatches('0555123456', [null, null, '+213555123456'])).toBe(true)
  })
  it('non conforme si aucun ne correspond, ou si le colis n’en a pas', () => {
    expect(phoneMatches('0555123456', ['+213555123457'])).toBe(false)
    expect(phoneMatches('0555123456', [null, null, null])).toBe(false)
  })
  it('réclamation sans téléphone : rien à comparer', () => {
    expect(phoneMatches(null, ['+213555123456'])).toBeNull()
    expect(phoneMatches('  ', ['+213555123456'])).toBeNull()
  })
})

describe('rapprochement du produit', () => {
  const A = { productId: '1', productName: 'Robe Été Fleurie', productSku: 'SKU-A', quantity: 1 }
  const B = { productId: '2', productName: 'Sandales  cuir', productSku: 'SKU-B', quantity: 1 }
  const C = { productId: '3', productName: 'robe ete fleurie', productSku: null, quantity: 1 }

  it('normalise minuscules, accents, espaces', () => {
    expect(normalizeProductName('  Robe   ÉTÉ  Fleurie ')).toBe('robe ete fleurie')
  })
  it('SKU fourni : il fait référence, égalité exacte', () => {
    expect(matchProduct([A, B], { sku: 'SKU-B', name: 'Robe Été Fleurie' })).toBe(B)
    expect(matchProduct([A, B], { sku: ' SKU-B ', name: null })).toBe(B)
    expect(matchProduct([A, B], { sku: 'sku-b', name: null })).toBeNull()
  })
  it('SKU fourni absent du colis : aucun repli, ni sur le nom ni sur le produit unique', () => {
    expect(matchProduct([A, B], { sku: 'INCONNU', name: 'ROBE ETE FLEURIE' })).toBeNull()
    expect(matchProduct([A], { sku: 'INCONNU', name: 'Robe Été Fleurie' })).toBeNull()
  })
  it('SKU vide ou blanc : traité comme absent', () => {
    expect(matchProduct([A, B], { sku: '  ', name: 'sandales cuir' })).toBe(B)
  })
  it('1. sans SKU, le nom normalisé, s’il désigne un seul produit', () => {
    expect(matchProduct([A, B], { sku: null, name: 'sandales cuir' })).toBe(B)
  })
  it('normalise la ponctuation : toute suite hors lettres et chiffres devient une espace', () => {
    expect(normalizeProductName('Produit — 05 Bright & butta')).toBe('produit 05 bright butta')
    expect(normalizeProductName('Lait-Crème  (75ml)')).toBe('lait creme 75ml')
  })
  it('1. séparateur de variante différent (cas ALM-2026-000129) : rapproché, sans retenir l’autre variante', () => {
    const variant05 = {
      productId: 'a', productName: 'Nyx U Butta Werk Buttermelt Highlither Bmh15 5g 05 Bright & butta',
      productSku: 'NYX-U-BUTTA-WERK-BUTTERMELT-HIGHLITHER-BMH15-5G-01', quantity: 1,
    }
    const variant15 = {
      productId: 'b', productName: 'Nyx U Butta Werk Buttermelt Highlither Bmh15 5g 15 U butta werk',
      productSku: 'NYX-U-BUTTA-WERK-BUTTERMELT-HIGHLITHER-BMH15-5G-02', quantity: 1,
    }
    const wanted = { sku: null, name: 'Nyx U Butta Werk Buttermelt Highlither Bmh15 5g — 05 Bright & butta' }
    expect(matchProduct([variant15, variant05, A, B], wanted)).toBe(variant05)
    expect(matchProduct([variant15, A, B], wanted)).toBeNull()
  })
  it('1. deux produits du même nom : pas de rapprochement par le nom', () => {
    expect(matchProduct([A, C], { sku: null, name: 'Robe été fleurie' })).toBeNull()
  })
  it('2. sans SKU, sinon le produit unique du colis', () => {
    expect(matchProduct([A], { sku: null, name: 'Autre chose' })).toBe(A)
  })
  it('3. sinon aucun', () => {
    expect(matchProduct([A, B], { sku: null, name: 'Autre chose' })).toBeNull()
    expect(matchProduct([], { sku: 'SKU-A', name: 'Robe' })).toBeNull()
  })
})

describe('dates ZR (parseZrDate)', () => {
  it('format ZR : sans fuseau, 7 décimales → tronqué à la milliseconde, lu en UTC', () => {
    const d = parseZrDate('2026-12-06T11:38:28.9695845')
    expect(d?.toISOString()).toBe('2026-12-06T11:38:28.969Z')
  })
  it.each([
    ['2026-12-06T11:38:28', '2026-12-06T11:38:28.000Z'],
    ['2026-12-06T11:38:28.5', '2026-12-06T11:38:28.500Z'],
    ['2026-12-06T11:38', '2026-12-06T11:38:00.000Z'],
    ['2026-12-06', '2026-12-06T00:00:00.000Z'],
    [' 2026-12-06T11:38:28.9695845 ', '2026-12-06T11:38:28.969Z'],
    ['2026-12-06T11:38:28.9695845Z', '2026-12-06T11:38:28.969Z'],
    ['2026-12-06T12:38:28.9695845+01:00', '2026-12-06T11:38:28.969Z'],
    ['2026-12-06T12:38:28+0100', '2026-12-06T11:38:28.000Z'],
  ])('%j → %s', (raw, iso) => expect(parseZrDate(raw)?.toISOString()).toBe(iso))

  it('indépendant du fuseau du serveur', () => {
    const tz = process.env.TZ
    process.env.TZ = 'Africa/Algiers'
    try {
      expect(parseZrDate('2026-12-06T11:38:28.9695845')?.toISOString()).toBe('2026-12-06T11:38:28.969Z')
    } finally {
      process.env.TZ = tz
    }
  })

  it.each([
    [null], [undefined], [''], ['   '], ['pas une date'], ['06/12/2026'],
    ['2026-02-30T10:00:00'], ['2026-13-01T10:00:00'], ['2026-12-06T25:00:00'],
    ['0001-01-01T00:00:00Z garbage'],
  ])('illisible ou vide %j → null', (raw) => expect(parseZrDate(raw)).toBeNull())
})

// ── Scénarios ────────────────────────────────────────────────────────────────

describe('verifyClaimShipment', () => {
  it('sans intégration active : skipped, aucun appel à ZR', async () => {
    mockCreds.mockResolvedValue({ ok: false, reason: 'not_connected' })
    expect(await verifyClaimShipment(input())).toEqual({ outcome: 'skipped' })
    expect(zr.calls).toHaveLength(0)
  })

  it('identifiants illisibles : UNVERIFIED, aucun appel à ZR', async () => {
    mockCreds.mockResolvedValue({ ok: false, reason: 'unreadable' })
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(zr.calls).toHaveLength(0)
  })

  it('1. colis livré, produit et téléphone conformes → VERIFIED sans signalement', async () => {
    const p = parcel()
    zr.parcels.push(p)
    const res = await verifyClaimShipment(input({ productSku: 'NK-AM-42' }))

    expect(res).toEqual({
      outcome: 'recorded',
      shipment: {
        provider:           'ZR_EXPRESS',
        externalParcelId:   p.id,
        trackingNumber:     p.trackingNumber,
        externalOrderId:    ORDER,
        matchedProductSku:  'NK-AM-42',
        matchedProductName: 'Nike Air Max',
        deliveredAt:        new Date('2026-12-02T09:30:00.123Z'),
        verificationStatus: 'VERIFIED',
        flags:              [],
        verifiedAt:         expect.any(Date),
      },
    })
    expect(zr.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/parcels/search',
      `GET /api/v1/parcels/${p.id}`,
    ])
  })

  it('2. colis introuvable → PARCEL_NOT_FOUND, réclamation à créer', async () => {
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({
      outcome: 'recorded',
      shipment: { verificationStatus: 'PARCEL_NOT_FOUND', externalParcelId: null, verifiedAt: expect.any(Date) },
    })
  })

  it('2. plusieurs envois normaux → PARCEL_NOT_FOUND, détail non demandé', async () => {
    zr.parcels.push(parcel(), parcel())
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
    expect(zr.calls).toHaveLength(1)
  })

  it('2. seul un colis retour existe → PARCEL_NOT_FOUND', async () => {
    zr.parcels.push(parcel({ isReturn: true }))
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'PARCEL_NOT_FOUND' } })
  })

  it('3. deliveredAt vide → bloquée', async () => {
    zr.parcels.push(parcel({ deliveredAt: null, state: { name: 'in_transit' } }))
    expect(await verifyClaimShipment(input())).toEqual({
      outcome: 'blocked',
      code:    'PARCEL_NOT_DELIVERED',
      message: "Votre colis n'a pas encore été livré.",
    })
  })

  it.each([
    ['returnedAt', { returnedAt: '2026-12-03T10:00:00Z' }],
    ['markedAsReturnAt', { markedAsReturnAt: '2026-12-03T10:00:00Z' }],
    ['returnedAt sans livraison', { returnedAt: '2026-12-03T10:00:00Z', deliveredAt: null }],
  ])('4. %s renseigné → bloquée', async (_label, overrides) => {
    zr.parcels.push(parcel(overrides))
    expect(await verifyClaimShipment(input())).toEqual({
      outcome: 'blocked',
      code:    'PARCEL_RETURNED',
      message: "Ce colis n'a pas été livré.",
    })
  })

  it('dates au format ZR : retour sans fuseau → bloquée', async () => {
    zr.parcels.push(parcel({ returnedAt: '2026-12-06T11:38:28.9695845' }))
    expect(await verifyClaimShipment(input())).toMatchObject({ outcome: 'blocked', code: 'PARCEL_RETURNED' })
  })

  it('deliveredAt illisible : traité comme absent → bloquée « pas encore livré »', async () => {
    zr.parcels.push(parcel({ deliveredAt: 'n/a' }))
    expect(await verifyClaimShipment(input())).toMatchObject({ outcome: 'blocked', code: 'PARCEL_NOT_DELIVERED' })
  })

  it('returnedAt / markedAsReturnAt illisibles : traités comme absents', async () => {
    zr.parcels.push(parcel({ returnedAt: '???', markedAsReturnAt: '0000' }))
    expect(await verifyClaimShipment(input())).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'VERIFIED' } })
  })

  it('SKU fourni absent d’un colis à produit unique → PRODUCT_NOT_MATCHED', async () => {
    zr.parcels.push(parcel())
    const res = await verifyClaimShipment(input({ productSku: 'AUTRE-SKU' }))
    expect(res).toMatchObject({ shipment: { flags: ['PRODUCT_NOT_MATCHED'], matchedProductSku: null } })
  })

  it('5. téléphone différent → créée, PHONE_MISMATCH', async () => {
    zr.parcels.push(parcel())
    const res = await verifyClaimShipment(input({ customerPhone: '0661 00 00 00' }))
    expect(res).toMatchObject({ shipment: { verificationStatus: 'VERIFIED', flags: ['PHONE_MISMATCH'] } })
  })

  it('5. téléphone conforme sur number3 → aucun signalement', async () => {
    zr.parcels.push(parcel({ customer: { name: 'X', phone: { number1: '+213661000000', number2: null, number3: '+213555123456' } } }))
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { flags: [] } })
  })

  it('5. réclamation sans téléphone → aucun signalement de téléphone', async () => {
    zr.parcels.push(parcel())
    expect(await verifyClaimShipment(input({ customerPhone: null }))).toMatchObject({ shipment: { flags: [] } })
  })

  it('6. produit non rapproché → créée, PRODUCT_NOT_MATCHED, SKU vide', async () => {
    zr.parcels.push(parcel({
      orderedProducts: [
        { productId: '1', productName: 'Robe', productSku: 'SKU-A', quantity: 1 },
        { productId: '2', productName: 'Sac',  productSku: 'SKU-B', quantity: 1 },
      ],
    }))
    const res = await verifyClaimShipment(input({ productName: 'Chaussures' }))
    expect(res).toMatchObject({
      shipment: {
        verificationStatus: 'VERIFIED',
        flags:              ['PRODUCT_NOT_MATCHED'],
        matchedProductSku:  null,
        matchedProductName: null,
      },
    })
  })

  it('5 + 6. signalements cumulés', async () => {
    zr.parcels.push(parcel({
      orderedProducts: [
        { productId: '1', productName: 'Robe', productSku: 'SKU-A', quantity: 1 },
        { productId: '2', productName: 'Sac',  productSku: 'SKU-B', quantity: 1 },
      ],
    }))
    const res = await verifyClaimShipment(input({ customerPhone: '0661000000', productName: 'Chaussures' }))
    expect(res).toMatchObject({ shipment: { flags: ['PHONE_MISMATCH', 'PRODUCT_NOT_MATCHED'] } })
  })

  it('8. deux produits du même colis : deux SKU distincts', async () => {
    zr.parcels.push(parcel({
      orderedProducts: [
        { productId: '1', productName: 'Robe', productSku: 'SKU-A', quantity: 1 },
        { productId: '2', productName: 'Sac',  productSku: 'SKU-B', quantity: 1 },
      ],
    }))
    const a = await verifyClaimShipment(input({ productName: 'Robe' }))
    const b = await verifyClaimShipment(input({ productSku: 'SKU-B' }))
    expect(a).toMatchObject({ shipment: { matchedProductSku: 'SKU-A' } })
    expect(b).toMatchObject({ shipment: { matchedProductSku: 'SKU-B' } })
  })

  it.each([
    ['429', { kind: 'status', status: 429 } as const, 'rate_limited'],
    ['500', { kind: 'status', status: 500 } as const, 'unreachable'],
    ['502', { kind: 'status', status: 502 } as const, 'unreachable'],
    ['erreur réseau', { kind: 'network' } as const, 'unreachable'],
  ])('9. %s → créée, UNVERIFIED', async (_label, failure, reason) => {
    zr.parcels.push(parcel())
    zr.fail(failure)
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED', verifiedAt: null } })
    expect(mockLog.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ reason }))
    expect(mockMarkUnverified).not.toHaveBeenCalled()
  })

  it('9. délai dépassé → créée, UNVERIFIED (budget global de 10 s)', async () => {
    zr.parcels.push(parcel())
    zr.fail({ kind: 'hang' })
    const timeouts: number[] = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms)
      return AbortSignal.abort(new DOMException('délai', 'TimeoutError'))
    })

    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(timeouts[0]).toBe(VERIFICATION_TIMEOUT_MS)
    expect(VERIFICATION_TIMEOUT_MS).toBe(10_000)
    expect(mockLog.info).toHaveBeenCalledWith('delivery.claim_verification', expect.objectContaining({ reason: 'timeout' }))
  })

  it('9. erreur sur le détail : UNVERIFIED, identifiant du colis gardé', async () => {
    const p = parcel()
    zr.parcels.push(p)
    zr.fail({ kind: 'status', status: 503, on: 'detail' })
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({
      shipment: { verificationStatus: 'UNVERIFIED', externalParcelId: p.id, trackingNumber: p.trackingNumber, deliveredAt: null },
    })
  })

  it('10. 401 → créée, UNVERIFIED, intégration marquée « à reconnecter »', async () => {
    zr.parcels.push(parcel())
    zr.fail({ kind: 'status', status: 401 })
    const res = await verifyClaimShipment(input())
    expect(res).toMatchObject({ outcome: 'recorded', shipment: { verificationStatus: 'UNVERIFIED' } })
    expect(mockMarkUnverified).toHaveBeenCalledWith('vendor-1', 'ZR_EXPRESS')
  })

  it('10. échec du marquage : la réclamation reste créée', async () => {
    zr.fail({ kind: 'status', status: 401 })
    mockMarkUnverified.mockRejectedValue(new Error('db down'))
    expect(await verifyClaimShipment(input())).toMatchObject({ shipment: { verificationStatus: 'UNVERIFIED' } })
  })

  it('aucune donnée ZR brute ni secret dans les journaux', async () => {
    const p = parcel({ customer: { name: 'Nom Très Personnel', phone: { number1: '+213770998877', number2: null, number3: null } } })
    zr.parcels.push(p)
    await verifyClaimShipment(input({ customerPhone: '0555123456' }))
    zr.fail({ kind: 'status', status: 401 })
    await verifyClaimShipment(input())

    const logged = allLogged()
    for (const forbidden of ['770998877', '555123456', 'Nom Très Personnel', p.trackingNumber, FAKE_SECRET, 'Nike']) {
      expect(logged).not.toContain(forbidden)
    }
  })
})
