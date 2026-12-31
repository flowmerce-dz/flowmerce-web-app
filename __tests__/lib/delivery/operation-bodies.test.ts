import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeZr, parcel, FAKE_SECRET, FAKE_TENANT } from './fake-zr'
import {
  getParcelForOperation,
  readDeliveryRate,
  readEndpointId,
  readProductSearch,
  readRefundResponse,
  readWebhookSecret,
} from '@/lib/delivery/zr-express/client'
import {
  buildExchangeBody,
  buildRefundBody,
  buildResendBody,
  findClaimedProduct,
  operationDescription,
  OperationBodyError,
  resolveOperationProduct,
} from '@/lib/delivery/zr-express/operation-bodies'
import { defaultParcelDimensions } from '@/lib/delivery/zr-express/config'
import { buildZrOperation } from '@/lib/delivery/zr-express/operations'
import type { OperationInput } from '@/lib/delivery/types'

const auth = { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT }
// Différentes de toutes celles des colis de test : leur origine se voit.
const DEFAULT_DIMS = { length: 41, width: 42, height: 43 }
let zr: ReturnType<typeof createFakeZr>

// Colis réaliste, tel que GET /parcels/{id} le renvoie (champs utiles et autres).
const realistic = () => parcel({
  id:            'a1b2c3d4-0000-4000-8000-000000000001',
  externalId:    'ALM-2026-000250',
  canBeReturned: true,
  returnPrice:   400,
  deliveryPrice: 600,
  deliveryType:  'home',
  weight:        { weight: 1.5 },
  deliveryAddress: {
    cityTerritoryId:     'city-16',
    districtTerritoryId: 'district-1601',
    street:              '12 rue des Oliviers',
    postalCode:          null,
    hubId:               'hub-alger',
  },
  customer: { name: 'Client Réel', phone: { number1: '+213555123456', number2: null, number3: '+213661000000' } },
  orderedProducts: [
    { productId: 'p-nike', productName: 'Nike Air Max', productSku: 'NK-AM-42', quantity: 1, unitPrice: 0, stockType: 'local', dimensions: { length: 30, width: 20, height: 12 } },
    { productId: 'p-sock', productName: 'Chaussettes', productSku: 'SOCK-1', quantity: 2, unitPrice: 300, stockType: 'warehouse', dimensions: { length: 10, width: 10, height: 2 } },
  ],
})

beforeEach(() => {
  zr = createFakeZr()
  vi.stubGlobal('fetch', vi.fn(zr.fetch))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function loaded() {
  const p = realistic()
  zr.parcels.push(p)
  return getParcelForOperation(auth, p.id)
}

describe('colis d’origine lu pour une opération', () => {
  it('reprend client, adresse, hub, type, poids, produits et dimensions', async () => {
    const p = await loaded()
    expect(p.canBeReturned).toBe(true)
    expect(p.returnPrice).toBe(400)
    expect(p.weight).toBe(1.5)
    expect(p.deliveryAddress?.hubId).toBe('hub-alger')
    expect(p.orderedProducts[0].dimensions).toEqual({ length: 30, width: 20, height: 12 })
  })
})

describe('échange', () => {
  it('corps complet : produit réclamé (SKU rapproché), quantité 1, champs du colis d’origine', async () => {
    const p = await loaded()
    const product = resolveOperationProduct({
      original: findClaimedProduct(p, 'NK-AM-42'), quantity: 1, flowmercePrice: 8900, defaultDimensions: DEFAULT_DIMS,
    })
    const body = buildExchangeBody(p, { product, amount: 400, description: operationDescription('clm_abcdefghij0123456789'), weightKg: 1.5, externalId: 'FLW-clm_1-ECH' })
    expect(body).toEqual({
      customer:         { phone: { number1: '+213555123456', number3: '+213661000000' }, name: 'Client Réel' },
      deliveryAddress:  { cityTerritoryId: 'city-16', districtTerritoryId: 'district-1601', street: '12 rue des Oliviers' },
      hubId:            'hub-alger',
      deliveryType:     'home',
      description:      'Flowmerce – réclamation 0123456789',
      // Référence déterministe (réclamation + type), cherchée avant toute relance.
      externalId:       'FLW-clm_1-ECH',
      originalParcelId: 'a1b2c3d4-0000-4000-8000-000000000001',
      amount:           400,
      weight:           { weight: 1.5 },
      // unitPrice à 0 chez ZR : prix enregistré dans Flowmerce.
      orderedProducts:  [{ productId: 'p-nike', productName: 'Nike Air Max', unitPrice: 8900, quantity: 1, length: 30, width: 20, height: 12, stockType: 'local' }],
    })
    // Aucun null envoyé (un champ fictif provoque un 400).
    expect(JSON.stringify(body)).not.toContain('null')
  })

  it('autre produit du catalogue : dimensions du catalogue, sinon celles du produit d’origine', async () => {
    const p = await loaded()
    const original = findClaimedProduct(p, 'NK-AM-42')
    const withDims = resolveOperationProduct({
      original, quantity: 2, flowmercePrice: null, defaultDimensions: DEFAULT_DIMS,
      catalog: { productId: 'p-new', name: 'Nike 43', sku: 'NK-AM-43', price: 9500, length: 31, width: 21, height: 13, weight: null },
    })
    expect(withDims).toMatchObject({ productId: 'p-new', unitPrice: 9500, quantity: 2, length: 31, width: 21, height: 13 })
    const noDims = resolveOperationProduct({
      original, quantity: 1, flowmercePrice: null, defaultDimensions: DEFAULT_DIMS,
      catalog: { productId: 'p-new', name: 'Nike 43', sku: null, price: null, length: null, width: null, height: null, weight: null },
    })
    expect(noDims).toMatchObject({ productId: 'p-new', length: 30, width: 20, height: 12, unitPrice: 0 })
  })

  it.each([null, '  '])('nom du produit manquant (%j), obligatoire chez ZR : erreur claire, avant tout appel', async (productName) => {
    const p = await loaded()
    const product = resolveOperationProduct({
      original: { ...p.orderedProducts[0], productName }, quantity: 1, flowmercePrice: null, defaultDimensions: DEFAULT_DIMS,
    })
    expect(() => buildExchangeBody(p, { product, amount: 0, description: 'd', weightKg: 1, externalId: 'FLW-x-ECH' })).toThrow(/Nom du produit manquant/)
  })

  it('adresse incomplète : erreur claire, avant tout appel', async () => {
    const p = await loaded()
    const product = resolveOperationProduct({ original: p.orderedProducts[0], quantity: 1, flowmercePrice: null, defaultDimensions: DEFAULT_DIMS })
    const noCity = { ...p, deliveryAddress: { ...p.deliveryAddress!, cityTerritoryId: null } }
    expect(() => buildExchangeBody(noCity, { product, amount: 0, description: 'd', weightKg: 1, externalId: 'FLW-x-ECH' })).toThrow(OperationBodyError)
  })
})

describe('dimensions par défaut', () => {
  const resolve = (o: Partial<Parameters<typeof resolveOperationProduct>[0]>) =>
    resolveOperationProduct({ original: null, quantity: 1, flowmercePrice: null, defaultDimensions: DEFAULT_DIMS, ...o })
  const catalog = (dims: { length: number | null; width: number | null; height: number | null }) =>
    ({ productId: 'p-new', name: 'Nike 43', sku: null, price: null, weight: null, ...dims })
  const NONE = { length: null, width: null, height: null }
  const ZERO = { length: 0, width: 0, height: 0 }

  it.each([
    ['absentes',             null],
    ['à 0',                  ZERO],
    ['incomplètes',          { length: 30, width: 20, height: null }],
    ['dont une seule est à 0', { length: 30, width: 0, height: 12 }],
  ])('produit réclamé, dimensions %s : les trois par défaut, aucune erreur', async (_l, dimensions) => {
    const p = await loaded()
    expect(resolve({ original: { ...p.orderedProducts[0], dimensions } })).toMatchObject({ productId: 'p-nike', ...DEFAULT_DIMS })
  })

  it('produit réclamé : le colis d’origine prime sur le défaut', async () => {
    const p = await loaded()
    expect(resolve({ original: p.orderedProducts[0] })).toMatchObject({ length: 30, width: 20, height: 12 })
  })

  it('produit du catalogue : catalogue, puis colis d’origine, puis défaut', async () => {
    const p = await loaded()
    const original = p.orderedProducts[0]
    const bare     = { ...original, dimensions: ZERO }
    expect(resolve({ original, catalog: catalog({ length: 31, width: 21, height: 13 }) })).toMatchObject({ length: 31, width: 21, height: 13 })
    expect(resolve({ original, catalog: catalog(ZERO) })).toMatchObject({ length: 30, width: 20, height: 12 })
    expect(resolve({ original: bare, catalog: catalog(NONE) })).toMatchObject({ productId: 'p-new', ...DEFAULT_DIMS })
    expect(resolve({ original: null, catalog: catalog(ZERO) })).toMatchObject({ productId: 'p-new', ...DEFAULT_DIMS })
  })

  it('produit réclamé introuvable : toujours une erreur', () => {
    expect(() => resolve({ original: null })).toThrow(/introuvable/)
  })

  it.each([
    ['40x25x15',        { length: 40, width: 25, height: 15 }],
    [' 40 X 25.5 x 15 ', { length: 40, width: 25.5, height: 15 }],
    ['1000x1000x1000',  { length: 1000, width: 1000, height: 1000 }],
  ])('ZR_DEFAULT_PARCEL_DIMENSIONS_CM=%j : valeur lue', (raw, dims) => {
    vi.stubEnv('ZR_DEFAULT_PARCEL_DIMENSIONS_CM', raw)
    expect(defaultParcelDimensions()).toEqual(dims)
  })

  it.each([
    undefined, '', '   ', '40', '40x25', '40x25x15x5', '40x25x', '0x25x15', '40x-5x15', '40x25x1001', 'axbxc', '40x25x15cm', 'InfinityxNaNx1',
  ])('ZR_DEFAULT_PARCEL_DIMENSIONS_CM=%j : 30x20x10', (raw) => {
    vi.stubEnv('ZR_DEFAULT_PARCEL_DIMENSIONS_CM', raw)
    expect(defaultParcelDimensions()).toEqual({ length: 30, width: 20, height: 10 })
  })

  it.each(['EXCHANGE', 'REPAIR_RESEND'] as const)('%s : colis sans dimensions, corps construit avec celles de la configuration', async (type) => {
    vi.stubEnv('ZR_DEFAULT_PARCEL_DIMENSIONS_CM', '40x25x15')
    const p = realistic()
    p.orderedProducts = [{ productId: 'p-nike', productName: 'Nike Air Max', productSku: 'NK-AM-42', quantity: 1, dimensions: ZERO }]
    zr.parcels.push(p)
    const input: OperationInput = {
      externalParcelId: p.id, matchedProductSku: 'NK-AM-42', claimId: 'clm_1', amount: 0, quantity: 1,
      productId: null, catalogProduct: null, flowmercePrice: null, feePayer: 'VENDOR', recipient: null,
    }
    const { body } = await buildZrOperation(auth, type, input)
    expect(body).toMatchObject({ orderedProducts: [{ productId: 'p-nike', length: 40, width: 25, height: 15 }] })
  })
})

describe('remboursement et récupération (POST /parcels/refund)', () => {
  it('isReturned, montant rendu, originalParcelId ; ni produits ni poids', async () => {
    const p = await loaded()
    const body = buildRefundBody(p, { amount: 8900, description: 'Flowmerce – réclamation X', externalId: 'FLW-clm_1-RMB' })
    expect(body).toEqual({
      customer:         { phone: { number1: '+213555123456', number3: '+213661000000' }, name: 'Client Réel' },
      deliveryAddress:  { cityTerritoryId: 'city-16', districtTerritoryId: 'district-1601', street: '12 rue des Oliviers' },
      hubId:            'hub-alger',
      deliveryType:     'home',
      description:      'Flowmerce – réclamation X',
      amount:           8900,
      externalId:       'FLW-clm_1-RMB',
      isReturned:       true,
      originalParcelId: 'a1b2c3d4-0000-4000-8000-000000000001',
    })
  })
  it('montant à 0, même après arrondi : refusé avant l’appel (ZR exige plus de 0)', async () => {
    const p = await loaded()
    for (const amount of [0, 0.004]) {
      expect(() => buildRefundBody(p, { amount, description: 'd', externalId: 'FLW-x-RMB' })).toThrow('Indiquez le montant à rendre au client')
    }
  })
  it('montant négatif refusé', async () => {
    const p = await loaded()
    expect(() => buildRefundBody(p, { amount: -1, description: 'd', externalId: 'FLW-x-RMB' })).toThrow('Montant invalide.')
  })
})

describe('renvoi après réparation (POST /parcels)', () => {
  it('reprend le colis d’origine, sans originalParcelId, stateId ni hubStockId', async () => {
    const p = await loaded()
    const product = resolveOperationProduct({ original: findClaimedProduct(p, 'SOCK-1'), quantity: 1, flowmercePrice: null, defaultDimensions: DEFAULT_DIMS })
    const body = buildResendBody(p, { product, amount: 0, description: 'Flowmerce – réclamation X', weightKg: 1.5, externalId: 'FLW-clm_1-REN' })
    expect(body).toEqual({
      customer:        { phone: { number1: '+213555123456', number3: '+213661000000' }, name: 'Client Réel' },
      deliveryAddress: { cityTerritoryId: 'city-16', districtTerritoryId: 'district-1601', street: '12 rue des Oliviers' },
      hubId:           'hub-alger',
      orderedProducts: [{
        productId: 'p-sock', productName: 'Chaussettes', productSku: 'SOCK-1', unitPrice: 300, quantity: 1,
        length: 10, width: 10, height: 2, stockType: 'warehouse',
      }],
      deliveryType: 'home',
      description:  'Flowmerce – réclamation X',
      amount:       0,
      weight:       { weight: 1.5 },
      externalId:   'FLW-clm_1-REN',
    })
    expect(body).not.toHaveProperty('originalParcelId')
    expect(body).not.toHaveProperty('stateId')
    expect(body).not.toHaveProperty('hubStockId')
  })
})

describe('réponses lues défensivement', () => {
  it('remboursement : plusieurs formes possibles', () => {
    expect(readRefundResponse({ id: 'r1', trackingNumber: 'T1', returnPrice: '400' })).toEqual({
      newParcel: null, returnParcel: { parcelId: 'r1', trackingNumber: 'T1' }, deliveryPrice: null, returnPrice: 400,
    })
    expect(readRefundResponse({ returnParcelId: 'r2', returnParcelTrackingNumber: 'T2' }).returnParcel)
      .toEqual({ parcelId: 'r2', trackingNumber: 'T2' })
    expect(readRefundResponse({ data: { parcelId: 'r3' } }).returnParcel).toEqual({ parcelId: 'r3', trackingNumber: null })
    expect(readRefundResponse(null).returnParcel).toBeNull()
    expect(readRefundResponse('ok').returnParcel).toBeNull()
  })
  it('catalogue : items, data ou tableau racine ; item sans id écarté', () => {
    const items = [{ id: 'x', name: 'A', sku: 'S', price: 10, dimensions: { length: 1, width: 2, height: 3 } }, { name: 'sans id' }]
    expect(readProductSearch({ items })).toHaveLength(1)
    expect(readProductSearch({ data: items })[0]).toMatchObject({ productId: 'x', length: 1, width: 2, height: 3 })
    expect(readProductSearch([{ productId: 'y', productName: 'B', unitPrice: '5' }])[0]).toMatchObject({ productId: 'y', name: 'B', price: 5 })
    expect(readProductSearch({ nothing: true })).toEqual([])
  })
  it('tarif : selon le type de livraison, sinon null (« estimation indisponible »)', () => {
    expect(readDeliveryRate({ homeDeliveryPrice: 600, stopDeskPrice: 400 }, 'home')).toBe(600)
    expect(readDeliveryRate({ homeDeliveryPrice: 600, stopDeskPrice: 400 }, 'pickup-point')).toBe(400)
    expect(readDeliveryRate(550, 'home')).toBe(550)
    expect(readDeliveryRate([{ deliveryType: 'pickup-point', price: 300 }, { deliveryType: 'home', price: 500 }], 'home')).toBe(500)
    expect(readDeliveryRate({ rates: [{ price: 450 }] }, 'home')).toBe(450)
    expect(readDeliveryRate({ unrelated: 'x' }, 'home')).toBeNull()
    expect(readDeliveryRate([{ price: 1 }, { price: 2 }], 'home')).toBeNull()
  })
  it('secret : whsec_ seulement, plusieurs emplacements', () => {
    const s = 'whsec_' + 'A'.repeat(32)
    expect(readWebhookSecret(s)).toBe(s)
    expect(readWebhookSecret({ key: s })).toBe(s)
    expect(readWebhookSecret({ data: { secret: s } })).toBe(s)
    expect(readWebhookSecret({ key: 'pas-un-secret' })).toBeNull()
  })
  it('identifiant d’endpoint', () => {
    expect(readEndpointId({ id: 'ep_1' })).toBe('ep_1')
    expect(readEndpointId({ data: { endpointId: 'ep_2' } })).toBe('ep_2')
    expect(readEndpointId({})).toBeNull()
  })
})
