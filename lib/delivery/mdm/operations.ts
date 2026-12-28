// lib/delivery/mdm/operations.ts — Flowmerce
//
// Opérations logistiques chez MDM Express, pour lib/delivery/operations.ts.
// Toujours lancées par le marchand (fenêtre de confirmation). Le colis
// d'origine est RELU juste avant (aperçu et construction de la demande) et
// son drapeau `canExchange` / `canRefund` vérifié. Ces drapeaux ne protègent
// PAS des doublons (vu sur un compte réel) : le verrou (réclamation, type) de
// lib/delivery/operations.ts s'en charge.
//
//   Exchange → EXCHANGE       POST …/{origine}/exchange, à l'identique : même
//                             produit, même quantité envoyés et repris ;
//                             montants 0, `isShippingFree: true`,
//                             `isFulfilledByUs` repris du colis d'origine.
//                             `deliveryId` = colis NEW, `exchangeId` = colis
//                             RETURN. Étape finale « Produit reçu » (marchand).
//   Refund   → REFUND         POST …/{origine}/refund, `amountToRefund: 0`,
//                             seulement le produit réclamé (quantité 1).
//                             `refundId` = colis RETURN. Étape finale
//                             « Remboursement effectué » : le marchand rend
//                             l'argent lui-même, jamais MDM.
//   Repair   → REPAIR_PICKUP  aucun appel (étape manuelle, adapter.manualSteps) :
//                             le client envoie lui-même le produit.
//            → REPAIR_RESEND  POST /api/v2/shipping/parcels vers le client et
//                             l'adresse du colis d'origine, `productsPrice: 0`,
//                             `isShippingFree: true`, montant 0.
//
// Produit : celui rapproché à la vérification (ID MDM porté par
// `matchedProductSku`) ou le seul du colis ; sinon le marchand le choisit.
// Jamais tout le colis par défaut.
//
// Stop desk (échange, renvoi) : présélectionné ; bureaux ACTIFS de la wilaya
// du client (GET …/companies/offices) et, si MDM le dit, de la société du
// colis (`company` du colis = `company.name` du bureau : NON CONFIRMÉ). Aucun
// bureau : domicile. Le serveur revérifie le bureau choisi.
//
// Référence : `FLW-<réclamation>-<ECH|RMB|REN>`, déterministe, écrite dans
// `notes` ; aucune donnée personnelle. MDM ne permet ni de retrouver une
// opération par cette référence, ni d'annuler un échange ou un colis :
// une issue inconnue n'est JAMAIS relancée (`noOperationLookup`).
//
// NON CONFIRMÉ (isolé ici, docs/livraison/mdm-api.md) : création d'un échange
// et d'un nouveau colis, format du téléphone à la création (`mdmCreationPhone`),
// bureaux acceptés selon la société du colis (`officesFor`).

import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import type {
  CreatedOperation,
  DeliveryDesk,
  DeliveryMode,
  DeliveryModeChoice,
  DraftProduct,
  OperationInput,
  OperationPreview,
  OperationTarget,
} from '@/lib/delivery/types'
import {
  calculateMdmFees,
  createMdmExchange,
  createMdmParcel,
  createMdmRefund,
  getMdmOffices,
  getMdmParcel,
  MDM_CARRIER,
  MdmError,
  type MdmAuth,
  type MdmExchangeBody,
  type MdmOffice,
  type MdmParcel,
  type MdmParcelBody,
  type MdmParcelProduct,
  type MdmRefundBody,
} from './client'
import { isMdmOriginParcel } from './shipments'

/** Demande préparée par `buildMdmOperation`, opaque pour le code métier. */
export type MdmOperationRequest =
  | { kind: 'exchange'; reference: string; origin: string; body: MdmExchangeBody }
  | { kind: 'refund';   reference: string; origin: string; body: MdmRefundBody }
  | { kind: 'parcel';   reference: string; origin: string; body: MdmParcelBody }

const SUFFIX: Readonly<Record<DeliveryOperationType, string>> = {
  EXCHANGE:      'ECH',
  REFUND:        'RMB',
  REPAIR_PICKUP: 'PCK',
  REPAIR_RESEND: 'REN',
}

const LABEL: Readonly<Record<DeliveryOperationType, string>> = {
  EXCHANGE:      'échange',
  REFUND:        'récupération pour remboursement',
  REPAIR_PICKUP: 'récupération pour réparation',
  REPAIR_RESEND: 'renvoi après réparation',
}

const MANUAL = `Créez cette opération vous-même dans votre espace ${MDM_CARRIER}.`

/** Référence stable et unique par réclamation et par opération. Aucune donnée personnelle. */
export function mdmReference(claimId: string, type: DeliveryOperationType): string {
  return `FLW-${claimId.trim()}-${SUFFIX[type]}`.slice(0, 120)
}

/** Note écrite sur l'opération chez MDM : la référence, et rien d'autre de propre au client. */
export function mdmNotes(reference: string, type: DeliveryOperationType): string {
  return `Flowmerce ${reference} (${LABEL[type]})`
}

/** Message affichable pour une erreur MDM (jamais la clé). */
export function mdmErrorMessage(err: unknown, phase: 'read' | 'create'): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof MdmError)) return 'Une erreur est survenue. Réessayez.'
  if (err.permissionMissing) {
    return `La clé API ${MDM_CARRIER} n’a pas la permission nécessaire pour cette action. `
      + `Ajoutez-la dans votre espace ${MDM_CARRIER}, puis réessayez.`
  }
  switch (err.code) {
    case 'unauthorized': return `Clé API ${MDM_CARRIER} refusée. Reconnectez ${MDM_CARRIER} dans Intégration livraison.`
    case 'rate_limited': return `Quota de requêtes ${MDM_CARRIER} atteint. Réessayez dans une minute.`
    case 'unreachable':  return `${MDM_CARRIER} est injoignable. Réessayez.`
    case 'timeout':
      return phase === 'create'
        ? `${MDM_CARRIER} n’a pas répondu à temps.`
        : `${MDM_CARRIER} n’a pas répondu à temps. Réessayez.`
    case 'search_incomplete':
      return `${MDM_CARRIER} n’a pas pu terminer la recherche anti-doublon. Statut incertain.`
    case 'unexpected':
      if (err.detail) return `${MDM_CARRIER} a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `${MDM_CARRIER} a refusé la demande (HTTP ${err.status}).`
      return `Réponse inattendue de ${MDM_CARRIER}. Réessayez.`
  }
}

/** Issue inconnue (délai dépassé, 5xx, réponse illisible) : jamais de nouvelle création. */
export function mdmUncertainMessage(reference: string | null): string {
  return `${MDM_CARRIER} n’a pas confirmé la création. Ne relancez pas : vérifiez dans votre espace ${MDM_CARRIER} `
    + 'les colis liés au colis d’origine'
    + (reference ? ` (note « Flowmerce ${reference} »)` : '')
    + `. S’il n’y est pas, créez l’opération vous-même : ${MDM_CARRIER} ne permet pas d’annuler un échange ou un colis.`
}

/**
 * Téléphone pour une CRÉATION : `0XXXXXXXXX` (HYPOTHÈSE NON CONFIRMÉE ; la
 * lecture renvoie `(+213)XXXXXXXXX`). +213, 00213 ou 213 remplacé par 0.
 * null si ce n'est pas un numéro algérien à 9 chiffres.
 */
export function mdmCreationPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00213')) d = d.slice(5)
  else if (d.startsWith('213') && d.length === 12) d = d.slice(3)
  else if (d.startsWith('0') && d.length === 10) d = d.slice(1)
  return /^[1-9]\d{8}$/.test(d) ? `0${d}` : null
}

// ── Colis d'origine ──────────────────────────────────────────────────────────

/** Colis d'origine relu ; absent, d'une autre boutique ou d'un autre type : aucune création. */
async function originalParcel(auth: MdmAuth, trackingId: string): Promise<MdmParcel> {
  const parcel = await getMdmParcel(auth, trackingId)
  if (!parcel || !isMdmOriginParcel(parcel, auth)) {
    throw new OperationInputError(`Colis d’origine ${trackingId} introuvable dans votre boutique ${MDM_CARRIER}. ${MANUAL}`)
  }
  return parcel
}

/** Drapeau MDM de l'opération, relu juste avant. */
function checkAllowed(parcel: MdmParcel, type: DeliveryOperationType): void {
  if (type === 'EXCHANGE' && !parcel.flags.canExchange) {
    throw new OperationInputError(`${MDM_CARRIER} n’autorise pas d’échange sur ce colis pour le moment. ${MANUAL}`)
  }
  if (type === 'REFUND' && !parcel.flags.canRefund) {
    throw new OperationInputError(`${MDM_CARRIER} n’autorise pas de récupération sur ce colis pour le moment. ${MANUAL}`)
  }
}

/** Produit réclamé, de façon certaine : rapproché à la vérification, ou seul produit du colis. */
function certainProduct(parcel: MdmParcel, matched: string | null): MdmParcelProduct | null {
  const id = matched?.trim()
  if (id) {
    const hit = parcel.products.find((p) => p.trackingId === id)
    if (hit) return hit
  }
  return parcel.products.length === 1 ? parcel.products[0] : null
}

/** Produit de l'opération : celui choisi par le marchand, sinon le produit certain. Jamais tout le colis. */
function chosenProduct(parcel: MdmParcel, productId: string | null, matched: string | null): MdmParcelProduct {
  if (parcel.products.length === 0) {
    throw new OperationInputError(`Aucun produit lisible dans le colis d’origine chez ${MDM_CARRIER}. ${MANUAL}`)
  }
  if (productId) {
    const hit = parcel.products.find((p) => p.trackingId === productId)
    if (!hit) throw new OperationInputError('Ce produit n’est pas dans le colis d’origine : choisissez-en un dans la liste.')
    return hit
  }
  const certain = certainProduct(parcel, matched)
  if (!certain) throw new OperationInputError('Choisissez le produit concerné dans la liste.')
  return certain
}

const toDraft = (p: MdmParcelProduct): DraftProduct => ({
  productId: p.trackingId,
  name:      p.name ? (p.quantity > 1 ? `${p.name} (×${p.quantity})` : p.name) : null,
  sku:       null,
})

// ── Bureaux ──────────────────────────────────────────────────────────────────

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase()

/**
 * Bureaux proposés : actifs, de la wilaya du client et, quand MDM indique la
 * société du colis ET celle du bureau, de la même société (correspondance
 * des noms NON CONFIRMÉE). Wilaya inconnue : aucun bureau. Lève.
 */
export async function officesFor(auth: MdmAuth, parcel: MdmParcel): Promise<MdmOffice[]> {
  const stateId = parcel.destination.stateId
  if (!stateId) return []
  const company = parcel.company ? fold(parcel.company) : null
  return (await getMdmOffices(auth, stateId)).filter((o) =>
    o.enabled
    && (o.stateId === null || o.stateId === stateId)
    && (company === null || o.company === null || fold(o.company) === company))
}

const toDesk = (o: MdmOffice): DeliveryDesk => ({ code: o.id, name: o.name, commune: o.cityName })

/** Bureau choisi, revérifié dans la liste proposée. */
async function checkedOffice(auth: MdmAuth, parcel: MdmParcel, stationCode: string | null | undefined): Promise<string> {
  const code = stationCode?.trim() ?? ''
  if (!code) throw new OperationInputError('Choisissez le bureau stop desk, ou passez à domicile.')
  const office = (await officesFor(auth, parcel)).find((o) => o.id === code)
  if (!office) {
    throw new OperationInputError(`Bureau ${MDM_CARRIER} inconnu, inactif ou hors de la wilaya du client : choisissez-en un dans la liste.`)
  }
  return office.id
}

// ── Aperçu ───────────────────────────────────────────────────────────────────

/** Frais d'un renvoi selon le mode ; indisponibles : null. */
async function resendFees(auth: MdmAuth, parcel: MdmParcel, product: MdmParcelProduct | null, mode: DeliveryMode): Promise<number | null> {
  const { cityId, streetAddress } = parcel.destination
  if (!product || !cityId || !streetAddress) return null
  try {
    return await calculateMdmFees(auth, {
      storeId:            auth.storeId,
      products:           [{ trackingId: product.trackingId, quantity: 1 }],
      destinationAddress: { cityId, streetAddress },
      productsPrice:      0,
      isShippingFree:     true,
      isStopDesk:         mode === 'STOP_DESK',
    })
  } catch {
    return null
  }
}

/** Fenêtre de confirmation : relit le colis d'origine et, s'il le faut, les bureaux. N'écrit rien. Lève. */
export async function previewMdmOperation(
  auth:   MdmAuth,
  type:   DeliveryOperationType,
  target: OperationTarget,
): Promise<OperationPreview> {
  if (type === 'REPAIR_PICKUP') throw new OperationInputError(`Étape faite par le client : rien n’est créé chez ${MDM_CARRIER}.`)
  const parcel = await originalParcel(auth, target.externalParcelId)
  checkAllowed(parcel, type)
  const certain = certainProduct(parcel, target.matchedProductSku)
  const preview: OperationPreview = {
    products:             parcel.products.map(toDraft),
    preselectedProductId: certain?.trackingId ?? null,
    // Frais d'un échange non exposés par l'API ; récupération : aucuns frais estimés.
    estimatedFees:        null,
    ...(type === 'REFUND' || type === 'REPAIR_RESEND' ? { productChoice: true } : {}),
    ...(type === 'EXCHANGE' || type === 'REPAIR_RESEND' ? { amountLocked: true } : {}),
  }
  if (type === 'REFUND') return preview

  let offices: MdmOffice[] | null
  try {
    offices = await officesFor(auth, parcel)
  } catch {
    offices = null // liste indisponible : domicile, la création reste possible
  }
  const state = parcel.destination.stateName ?? 'du client'
  const note = offices === null
    ? `Liste des bureaux ${MDM_CARRIER} indisponible : livraison à domicile. Réessayez plus tard pour un stop desk.`
    : offices.length > 0
      ? `Stop desk proposé : choisissez un bureau ${MDM_CARRIER} actif de la wilaya ${state}, ou passez à domicile.`
      : `Aucun bureau ${MDM_CARRIER} actif dans la wilaya ${state} : livraison à domicile.`
  const desks = (offices ?? []).map(toDesk)
  const desk = parcel.stopDeskId && desks.some((d) => d.code === parcel.stopDeskId)
    ? parcel.stopDeskId
    : desks.length === 1 ? desks[0].code : null
  const fees: DeliveryModeChoice['fees'] = type === 'REPAIR_RESEND'
    ? {
        HOME:      await resendFees(auth, parcel, certain, 'HOME'),
        STOP_DESK: desks.length > 0 ? await resendFees(auth, parcel, certain, 'STOP_DESK') : null,
      }
    : { HOME: null, STOP_DESK: null }
  return {
    ...preview,
    estimatedFees: type === 'REPAIR_RESEND' ? fees.HOME : null,
    deliveryMode: {
      value:    desks.length > 0 ? 'STOP_DESK' : 'HOME',
      detected: true,
      fees,
      desks,
      desk,
      note,
    },
  }
}

// ── Construction et création ─────────────────────────────────────────────────

/** Relit le colis d'origine et construit la demande, sans rien créer. Lève. */
export async function buildMdmOperation(
  auth:  MdmAuth,
  type:  DeliveryOperationType,
  input: OperationInput,
): Promise<MdmOperationRequest> {
  if (type === 'REPAIR_PICKUP') throw new OperationInputError(`Étape faite par le client : rien n’est créé chez ${MDM_CARRIER}.`)
  if (input.catalogProduct) throw new OperationInputError(`Échange vers un autre produit non pris en charge avec ${MDM_CARRIER}.`)
  if ((type === 'EXCHANGE' || type === 'REPAIR_RESEND') && input.amount !== 0) {
    throw new OperationInputError(`${MDM_CARRIER} n’encaisse rien pour cette opération : indiquez un montant de 0 DA.`)
  }
  // Remboursement : `amount` est rendu par le marchand lui-même (étape
  // manuelle) ; MDM reçoit toujours `amountToRefund: 0`.

  const parcel = await originalParcel(auth, input.externalParcelId)
  checkAllowed(parcel, type)
  const product   = chosenProduct(parcel, input.productId, input.matchedProductSku)
  const reference = mdmReference(input.claimId, type)
  const notes     = mdmNotes(reference, type)
  const quantity  = type === 'EXCHANGE' ? input.quantity : 1
  if (quantity > product.quantity) {
    throw new OperationInputError(`Quantité supérieure à celle du colis d’origine (${product.quantity}).`)
  }

  if (type === 'REFUND') {
    return {
      kind: 'refund', reference, origin: parcel.trackingId,
      body: { amountToRefund: 0, products: [{ trackingId: product.trackingId, quantity }], notes },
    }
  }

  const stopDesk = input.deliveryMode === 'STOP_DESK'
  const office   = stopDesk ? await checkedOffice(auth, parcel, input.stationCode) : null

  if (type === 'EXCHANGE') {
    if (parcel.isFulfilledByUs === null) {
      throw new OperationInputError(`Mode d’expédition du colis d’origine inconnu chez ${MDM_CARRIER}. ${MANUAL}`)
    }
    return {
      kind: 'exchange', reference, origin: parcel.trackingId,
      body: {
        productsToSend:        [{ trackingId: product.trackingId, quantity }],
        productsToCollect:     [{ trackingId: product.trackingId, quantity }],
        isShippingFree:        true,
        isFulfilledByUs:       parcel.isFulfilledByUs,
        isStopDesk:            stopDesk,
        ...(office ? { stopDeskId: office } : {}),
        amountToPayToClient:   0,
        amountToPayFromClient: 0,
        notes,
      },
    }
  }

  // REPAIR_RESEND : client et adresse du colis d'origine (données en clair, en transit seulement).
  const missing = (what: string) => new OperationInputError(`${what} chez ${MDM_CARRIER}. ${MANUAL}`)
  const { cityId, streetAddress } = parcel.destination
  if (!cityId || !streetAddress) throw missing('Adresse du colis d’origine inconnue')
  if (!parcel.client.firstName) throw missing('Nom du client du colis d’origine inconnu')
  const phone = mdmCreationPhone(parcel.client.phone)
  if (!phone) throw missing('Téléphone du client du colis d’origine inconnu ou invalide')
  const phone2 = mdmCreationPhone(parcel.client.phone2)
  return {
    kind: 'parcel', reference, origin: parcel.trackingId,
    body: {
      storeId:     auth.storeId,
      destination: { cityId, streetAddress },
      client:      {
        firstName: parcel.client.firstName,
        lastName:  parcel.client.lastName ?? '',
        phone,
        ...(phone2 && phone2 !== phone ? { phone2 } : {}),
      },
      products:       [{ trackingId: product.trackingId, quantity: 1 }],
      productsPrice:  0,
      isShippingFree: true,
      isStopDesk:     stopDesk,
      ...(office ? { stopDeskId: office } : {}),
      notes,
    },
  }
}

/** Crée l'opération chez MDM. Une seule requête de création, jamais rejouée ici. Lève. */
export async function createMdmOperation(auth: MdmAuth, request: MdmOperationRequest): Promise<CreatedOperation> {
  switch (request.kind) {
    case 'exchange': {
      const { exchangeId, deliveryId } = await createMdmExchange(auth, request.origin, request.body)
      return {
        parcels: [
          { role: 'NEW',    externalParcelId: deliveryId, trackingNumber: deliveryId },
          { role: 'RETURN', externalParcelId: exchangeId, trackingNumber: exchangeId },
        ],
        deliveryPrice: null,
        returnPrice:   null,
      }
    }
    case 'refund': {
      const { refundId } = await createMdmRefund(auth, request.origin, request.body)
      return {
        parcels:       [{ role: 'RETURN', externalParcelId: refundId, trackingNumber: refundId }],
        deliveryPrice: null,
        returnPrice:   null,
      }
    }
    case 'parcel': {
      const { trackingId } = await createMdmParcel(auth, request.body)
      return {
        parcels:       [{ role: 'NEW', externalParcelId: trackingId, trackingNumber: trackingId }],
        deliveryPrice: null,
        returnPrice:   null,
      }
    }
  }
}
