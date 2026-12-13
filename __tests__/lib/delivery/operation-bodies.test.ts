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

const auth = { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT }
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
afterEach(() => vi.unstubAllGlobals())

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
      original: findClaimedProduct(p, 'NK-AM-42'), quantity: 1, flowmercePrice: 8900,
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
      orderedProducts:  [{ productId: 'p-nike', unitPrice: 8900, quantity: 1, length: 30, width: 20, height: 12, stockType: 'local' }],
    })
    // Aucun null envoyé (un champ fictif provoque un 400).
    expect(JSON.stringify(body)).not.toContain('null')
  })

  it('autre produit du catalogue : dimensions du catalogue, sinon celles du produit d’origine', async () => {
    const p = await loaded()
    const original = findClaimedProduct(p, 'NK-AM-42')
    const withDims = resolveOperationProduct({
      original, quantity: 2, flowmercePrice: null,
      catalog: { productId: 'p-new', name: 'Nike 43', sku: 'NK-AM-43', price: 9500, length: 31, width: 21, height: 13, weight: null },
    })
    expect(withDims).toMatchObject({ productId: 'p-new', unitPrice: 9500, quantity: 2, length: 31, width: 21, height: 13 })
    const noDims = resolveOperationProduct({
      original, quantity: 1, flowmercePrice: null,
      catalog: { productId: 'p-new', name: 'Nike 43', sku: null, price: null, length: null, width: null, height: null, weight: null },
    })
    expect(noDims).toMatchObject({ productId: 'p-new', length: 30, width: 20, height: 12, unitPrice: 0 })
  })

  it('adresse incomplète ou dimensions inconnues : erreur claire, avant tout appel', async () => {
    const p = await loaded()
    const product = resolveOperationProduct({ original: p.orderedProducts[0], quantity: 1, flowmercePrice: null })
    const noCity = { ...p, deliveryAddress: { ...p.deliveryAddress!, cityTerritoryId: null } }
    expect(() => buildExchangeBody(noCity, { product, amount: 0, description: 'd', weightKg: 1, externalId: 'FLW-x-ECH' })).toThrow(OperationBodyError)
    const noDims = { ...p.orderedProducts[0], dimensions: null }
    expect(() => resolveOperationProduct({ original: noDims, quantity: 1, flowmercePrice: null })).toThrow(/Dimensions/)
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
  it('récupération seule (réparation) : montant 0 conservé', async () => {
    const p = await loaded()
    expect(buildRefundBody(p, { amount: 0, description: 'd', externalId: 'FLW-x-PCK' })).toMatchObject({ amount: 0, isReturned: true })
  })
  it('montant négatif refusé', async () => {
    const p = await loaded()
    expect(() => buildRefundBody(p, { amount: -1, description: 'd', externalId: 'FLW-x-RMB' })).toThrow('Montant invalide.')
  })
})

describe('renvoi après réparation (POST /parcels)', () => {
  it('reprend le colis d’origine, sans originalParcelId, stateId ni hubStockId', async () => {
    const p = await loaded()
    const product = resolveOperationProduct({ original: findClaimedProduct(p, 'SOCK-1'), quantity: 1, flowmercePrice: null })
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
