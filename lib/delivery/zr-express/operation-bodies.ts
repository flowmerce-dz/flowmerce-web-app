// lib/delivery/zr-express/operation-bodies.ts — Flowmerce
//
// Corps des requêtes de création chez ZR Express, construits à partir du colis
// d'origine (GET /parcels/{id}) et des choix du marchand. Fonctions pures.
//
// Règle : aucun champ n'est inventé, sauf le poids et les dimensions. Un champ
// facultatif sans valeur réelle n'est pas envoyé (une valeur fictive provoque
// un 400 chez ZR) ; un champ obligatoire sans valeur fait échouer la
// construction avec un message clair, avant tout appel.
//
// Exception : le poids et les dimensions, obligatoires chez ZR mais souvent
// absents ou à 0 sur le colis d'origine, prennent alors une valeur par défaut
// configurable (`defaultParcelWeightKg`, `defaultParcelDimensions` dans
// config.ts), passée en paramètre par operations.ts.
//
// Repris du colis d'origine : customer, deliveryAddress, hubId, deliveryType,
// et originalParcelId (sauf POST /parcels). `stateId` et `hubStockId` ne sont
// jamais envoyés.
//
// `externalId` : identifiant DÉTERMINISTE de l'opération
// (`operationExternalId`), et non celui de la commande d'origine. Avant toute
// nouvelle tentative, et pour lever une issue inconnue (délai dépassé…),
// l'opération est recherchée chez ZR sous cet identifiant : elle est
// rattachée si elle existe déjà, au lieu d'être créée une seconde fois.

import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import type { ZrCatalogProduct, ZrOperationParcel, ZrOperationProduct } from './client'
import type { ParcelDimensions } from './config'

/** Construction impossible : message affichable au marchand. */
export class OperationBodyError extends OperationInputError {
  constructor(message: string) {
    super(message)
    this.name = 'OperationBodyError'
  }
}

/** Produit envoyé, après choix du marchand (produit d'origine ou du catalogue). */
export interface OperationProduct {
  productId:   string
  productName: string | null
  productSku:  string | null
  unitPrice:   number
  quantity:    number
  length:      number
  width:       number
  height:      number
  weight:      number | null
  stockType:   string | null
}

const EXTERNAL_ID_SUFFIX: Record<DeliveryOperationType, string> = {
  EXCHANGE:      'ECH',
  REFUND:        'RMB',
  REPAIR_PICKUP: 'PCK',
  REPAIR_RESEND: 'REN',
}

/**
 * `externalId` de l'opération chez ZR : `FLW-<id de réclamation>-<type>`.
 * Toujours le même pour une réclamation et un type : clé de la recherche
 * d'une opération déjà créée.
 */
export function operationExternalId(claimId: string, type: DeliveryOperationType): string {
  return `FLW-${claimId}-${EXTERNAL_ID_SUFFIX[type]}`
}

/** `Flowmerce – réclamation <id court>` : 10 derniers caractères, en majuscules. */
export function operationDescription(claimId: string): string {
  return `Flowmerce – réclamation ${claimId.slice(-10).toUpperCase()}`
}

const positive = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

/**
 * Dimensions d'un produit du colis : `dimensions.{…}`, sinon à plat. `null` si
 * l'une des trois est absente ou à 0.
 */
export function productDimensions(p: ZrOperationProduct): ParcelDimensions | null {
  const length = p.dimensions?.length ?? p.length
  const width  = p.dimensions?.width  ?? p.width
  const height = p.dimensions?.height ?? p.height
  return positive(length) && positive(width) && positive(height) ? { length, width, height } : null
}

/** Produit réclamé dans le colis : celui du SKU rapproché, sinon le seul produit. */
export function findClaimedProduct(
  parcel: ZrOperationParcel,
  matchedSku: string | null,
): ZrOperationProduct | null {
  const sku = matchedSku?.trim()
  if (sku) {
    const bySku = parcel.orderedProducts.find((p) => p.productSku?.trim() === sku)
    if (bySku) return bySku
  }
  return parcel.orderedProducts.length === 1 ? parcel.orderedProducts[0] : null
}

/**
 * Produit à envoyer. `catalog` : autre produit choisi dans le catalogue ZR ;
 * ses dimensions viennent du catalogue, à défaut de celles du produit
 * d'origine. Dans tous les cas, `defaultDimensions` si aucune n'est connue ;
 * les trois viennent toujours de la même source. Prix unitaire : catalogue,
 * puis prix d'origine s'il n'est pas nul, puis le prix enregistré dans
 * Flowmerce, sinon 0.
 */
export function resolveOperationProduct(input: {
  original:     ZrOperationProduct | null
  catalog?:     ZrCatalogProduct | null
  quantity:     number
  flowmercePrice: number | null
  /** Dimensions déclarées si ni le catalogue ni le colis d'origine n'en portent. */
  defaultDimensions: ParcelDimensions
}): OperationProduct {
  const { original, catalog } = input
  const fallbackDims = (original && productDimensions(original)) ?? input.defaultDimensions

  if (catalog) {
    const dims = positive(catalog.length) && positive(catalog.width) && positive(catalog.height)
      ? { length: catalog.length, width: catalog.width, height: catalog.height }
      : fallbackDims
    return {
      productId:   catalog.productId,
      productName: catalog.name,
      productSku:  catalog.sku,
      unitPrice:   positive(catalog.price) ? catalog.price : 0,
      quantity:    input.quantity,
      ...dims,
      weight:      positive(catalog.weight) ? catalog.weight : null,
      stockType:   original?.stockType ?? null,
    }
  }

  if (!original?.productId) {
    throw new OperationBodyError('Produit réclamé introuvable dans le colis ZR : choisissez un produit du catalogue.')
  }
  return {
    productId:   original.productId,
    productName: original.productName,
    productSku:  original.productSku,
    unitPrice:   positive(original.unitPrice) ? original.unitPrice : positive(input.flowmercePrice) ? input.flowmercePrice : 0,
    quantity:    input.quantity,
    ...fallbackDims,
    weight:      positive(original.weight) ? original.weight : null,
    stockType:   original.stockType,
  }
}

/** Retire récursivement les `null`, `undefined`, chaînes vides et objets vides. */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined || v === '') continue
      const c = compact(v)
      if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).length === 0) continue
      out[k] = c
    }
    return out as T
  }
  return value
}

function customerOf(parcel: ZrOperationParcel) {
  const c = parcel.customer
  if (!c) return undefined
  return {
    phone:      c.phone ? { number1: c.phone.number1, number2: c.phone.number2, number3: c.phone.number3 } : undefined,
    customerId: c.customerId,
    name:       c.name,
  }
}

function addressOf(parcel: ZrOperationParcel, required: boolean) {
  const a = parcel.deliveryAddress
  if (required && (!a?.cityTerritoryId || !a?.districtTerritoryId)) {
    throw new OperationBodyError('Adresse du colis d’origine incomplète chez ZR (commune ou wilaya manquante).')
  }
  if (!a) return undefined
  const coords = a.coordinates && typeof a.coordinates.lat === 'number' && typeof a.coordinates.lng === 'number'
    ? { lat: a.coordinates.lat, lng: a.coordinates.lng }
    : undefined
  return {
    cityTerritoryId:     a.cityTerritoryId,
    districtTerritoryId: a.districtTerritoryId,
    street:              a.street,
    postalCode:          a.postalCode,
    coordinates:         coords,
  }
}

const hubOf = (parcel: ZrOperationParcel) => parcel.deliveryAddress?.hubId ?? parcel.hubId

function checkAmount(amount: number): number {
  if (!Number.isFinite(amount) || amount < 0) throw new OperationBodyError('Montant invalide.')
  return Math.round(amount * 100) / 100
}

export interface ExchangeBodyInput {
  /** Identifiant déterministe de l'opération (`operationExternalId`). */
  externalId:  string
  product:     OperationProduct
  amount:      number
  description: string
  weightKg:    number
}

/**
 * POST /parcels/exchange. `amount` : encaissé auprès du client à la livraison
 * du nouveau produit. `productName` est obligatoire (400 « ProductName is
 * required » sinon, vu sur un compte réel).
 */
export function buildExchangeBody(parcel: ZrOperationParcel, input: ExchangeBodyInput) {
  const p = input.product
  const productName = p.productName?.trim()
  if (!productName) {
    throw new OperationBodyError('Nom du produit manquant chez ZR : complétez-le dans votre catalogue ZR, ou choisissez un autre produit.')
  }
  return compact({
    customer:         customerOf(parcel),
    deliveryAddress:  addressOf(parcel, true),
    hubId:            hubOf(parcel),
    deliveryType:     parcel.deliveryType,
    description:      input.description,
    externalId:       input.externalId,
    originalParcelId: parcel.id,
    amount:           checkAmount(input.amount),
    weight:           { weight: input.weightKg },
    orderedProducts:  [{
      productId:   p.productId,
      productName,
      unitPrice:   p.unitPrice,
      quantity:    p.quantity,
      length:      p.length,
      width:       p.width,
      height:      p.height,
      stockType:   p.stockType,
    }],
  })
}

export interface RefundBodyInput {
  /** Identifiant déterministe de l'opération (`operationExternalId`). */
  externalId:  string
  amount:      number
  description: string
}

/**
 * POST /parcels/refund, avec récupération du produit (`isReturned: true`).
 * `amount` : rendu au client par le livreur, déduit du solde ZR du marchand.
 * Supérieur à 0, exigé par ZR (400 « Amount must be greater to zero »).
 */
export function buildRefundBody(parcel: ZrOperationParcel, input: RefundBodyInput) {
  const amount = checkAmount(input.amount)
  if (amount === 0) {
    throw new OperationBodyError('Indiquez le montant à rendre au client : ZR Express refuse un remboursement à 0 DA.')
  }
  return compact({
    customer:         customerOf(parcel),
    deliveryAddress:  addressOf(parcel, false),
    hubId:            hubOf(parcel),
    deliveryType:     parcel.deliveryType,
    description:      input.description,
    amount,
    externalId:       input.externalId,
    isReturned:       true,
    originalParcelId: parcel.id,
  })
}

export interface ResendBodyInput {
  /** Identifiant déterministe de l'opération (`operationExternalId`). */
  externalId:  string
  product:     OperationProduct
  amount:      number
  description: string
  weightKg:    number
}

/**
 * POST /parcels : renvoi du produit réparé. `amount` : encaissé auprès du
 * client à la livraison. Ni `originalParcelId`, ni `stateId`, ni `hubStockId`.
 */
export function buildResendBody(parcel: ZrOperationParcel, input: ResendBodyInput) {
  const p = input.product
  return compact({
    customer:        customerOf(parcel),
    deliveryAddress: addressOf(parcel, true),
    hubId:           hubOf(parcel),
    orderedProducts: [{
      productId:   p.productId,
      productName: p.productName,
      productSku:  p.productSku,
      unitPrice:   p.unitPrice,
      quantity:    p.quantity,
      length:      p.length,
      width:       p.width,
      height:      p.height,
      weight:      p.weight,
      stockType:   p.stockType,
    }],
    deliveryType: parcel.deliveryType,
    description:  input.description,
    amount:       checkAmount(input.amount),
    weight:       { weight: input.weightKg },
    externalId:   input.externalId,
  })
}
