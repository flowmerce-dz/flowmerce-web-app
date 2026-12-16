// lib/delivery/noest/operations.ts — Flowmerce
//
// Opérations logistiques chez NOEST Express, pour lib/delivery/operations.ts.
// Serveur uniquement.
//
//   Exchange → EXCHANGE        create/order `type_id` 2 (Échange), montant 0.
//                              Un seul colis (NEW) ; l'ancien produit n'est
//                              jamais tenu pour revenu sans la confirmation
//                              « Produit reçu » du marchand.
//   Refund   → REFUND          create/order `type_id` 3 (Pick-up), montant 0,
//                              toujours à domicile : le livreur récupère le
//                              produit, l'argent est rendu par le marchand
//                              (étape « Remboursement effectué »). Jamais
//                              `remboursement: 1`.
//   Repair   → REPAIR_PICKUP   `type_id` 3 (Pick-up), montant 0, à domicile.
//            → REPAIR_RESEND   `type_id` 1 (Livraison), montant 0.
//
// Mode (échange et renvoi) : stop desk présélectionné, le marchand choisit le
// bureau parmi ceux de la wilaya du colis d'origine (GET /desks, en cache) et
// peut passer à domicile ; aucun bureau dans la wilaya : domicile. Le serveur
// revérifie que le bureau existe et appartient à la wilaya. `station_code` =
// champ `code` (`1A`), JAMAIS la clé (`01A`, refusée par NOEST).
//
// Destinataire, wilaya, commune et adresse : ceux du colis d'origine, relu
// par get/trackings/info (données en clair). Colis illisible ou incomplet :
// aucune création, le marchand traite à la main dans NOEST.
//
// Référence : `FLW-<réclamation>-<ECH|RMB|PCK|REN>`, stable et unique par
// réclamation et par opération. NOEST refuse une référence déjà utilisée.
//
// Validation : create/order seulement ici ; le colis est enregistré par le
// code métier, PUIS validé (`validateNoestParcel`, sauf « Je valide moi-même »).
// Un échec de validation garde le colis, validation à relancer seule.

import type { DeliveryOperationType, DeliveryParcelRole } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import type { CreatedOperation, DeliveryDesk, OperationInput, OperationPreview, OperationTarget } from '@/lib/delivery/types'
import {
  createOrder,
  getDesks,
  getTrackingsInfo,
  NOEST_CARRIER,
  NOEST_TYPE,
  NoestError,
  validateOrder,
  type NoestAuth,
  type NoestDesk,
  type NoestOrderInput,
  type NoestTrackingInfo,
} from './client'
import { NOEST_PENDING_VALIDATION_EVENT, NOEST_VALIDATED_EVENT } from './states'

/** Demande préparée par `buildNoestOperation`, opaque pour le code métier. */
export interface NoestOperationRequest {
  order:    NoestOrderInput
  role:     DeliveryParcelRole
  /** valid/order à appeler une fois le colis enregistré (« Je valide moi-même » désactivé). */
  validate: boolean
}

const PLAN: Readonly<Record<DeliveryOperationType, {
  type:      1 | 2 | 3
  role:      DeliveryParcelRole
  suffix:    string
  label:     string
  /** Domicile ou stop desk au choix ; sinon toujours à domicile (pick-up). */
  modeChoice: boolean
}>> = {
  EXCHANGE:      { type: NOEST_TYPE.ECHANGE,   role: 'NEW',    suffix: 'ECH', label: 'échange',                       modeChoice: true },
  REFUND:        { type: NOEST_TYPE.PICKUP,    role: 'RETURN', suffix: 'RMB', label: 'remboursement',                 modeChoice: false },
  REPAIR_PICKUP: { type: NOEST_TYPE.PICKUP,    role: 'RETURN', suffix: 'PCK', label: 'récupération pour réparation',  modeChoice: false },
  REPAIR_RESEND: { type: NOEST_TYPE.LIVRAISON, role: 'NEW',    suffix: 'REN', label: 'renvoi après réparation',       modeChoice: true },
}

/** Message affichable pour une erreur NOEST (jamais le token ni le GUID). */
export function noestErrorMessage(err: unknown, phase: 'read' | 'create'): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof NoestError)) return 'Une erreur est survenue. Réessayez.'
  switch (err.code) {
    case 'unauthorized': return `Token ${NOEST_CARRIER} refusé. Reconnectez ${NOEST_CARRIER} dans Intégration livraison.`
    case 'rate_limited': return `Quota de requêtes ${NOEST_CARRIER} atteint. Réessayez dans une minute.`
    case 'unreachable':  return `${NOEST_CARRIER} est injoignable. Réessayez.`
    case 'timeout':
      return phase === 'create'
        ? `${NOEST_CARRIER} n’a pas répondu à temps.`
        : `${NOEST_CARRIER} n’a pas répondu à temps. Réessayez.`
    case 'search_incomplete':
      return `${NOEST_CARRIER} n’a pas pu terminer la recherche anti-doublon. Statut incertain.`
    case 'unexpected':
      if (err.detail) return `${NOEST_CARRIER} a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `${NOEST_CARRIER} a refusé la demande (HTTP ${err.status}).`
      return `Réponse inattendue de ${NOEST_CARRIER}. Réessayez.`
  }
}

/** Issue inconnue (délai dépassé, doublon sans n° connu) : jamais de nouvelle création. */
export function noestUncertainMessage(reference: string | null): string {
  return `${NOEST_CARRIER} n’a pas confirmé la création. Ne relancez pas : vérifiez dans votre espace ${NOEST_CARRIER}, `
    + `page « Prêt à expédier »${reference ? `, la commande de référence ${reference}` : ''}. Validez-la si elle y est, `
    + 'sinon créez-la vous-même.'
}

/** Téléphone accepté par create/order (9 à 10 chiffres) : +213 / 00213 remplacé par 0. null sinon. */
export function noestPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00213')) d = `0${d.slice(5)}`
  else if (d.startsWith('213') && d.length === 12) d = `0${d.slice(3)}`
  return d.length >= 9 && d.length <= 10 ? d : null
}

const clip = (s: string, max = 255) => (s.length > max ? s.slice(0, max) : s)

const MANUAL = `Créez cette opération vous-même dans votre espace ${NOEST_CARRIER}.`

/** Colis d'origine relu ; illisible : aucune création automatique. */
async function originalOrder(auth: NoestAuth, tracking: string): Promise<NoestTrackingInfo> {
  const info = (await getTrackingsInfo(auth, [tracking])).get(tracking)
  if (!info) throw new OperationInputError(`Colis d’origine ${tracking} introuvable chez ${NOEST_CARRIER}. ${MANUAL}`)
  return info
}

/** Données reprises du colis d'origine, contrôlées avant tout appel de création. */
function originalFields(info: NoestTrackingInfo) {
  const missing = (what: string) => new OperationInputError(`${what} chez ${NOEST_CARRIER}. ${MANUAL}`)
  if (!info.client) throw missing('Nom du client du colis d’origine inconnu')
  const phone = noestPhone(info.phone)
  if (!phone) throw missing('Téléphone du client du colis d’origine inconnu ou invalide')
  if (!info.adresse) throw missing('Adresse du colis d’origine inconnue')
  if (!info.commune) throw missing('Commune du colis d’origine inconnue')
  const wilaya = info.wilayaId
  if (wilaya === null || !Number.isInteger(wilaya) || wilaya < 1 || wilaya > 58) throw missing('Wilaya du colis d’origine inconnue')
  const phone2 = noestPhone(info.phone2)
  return {
    client:    clip(info.client),
    phone,
    ...(phone2 && phone2 !== phone ? { phone_2: phone2 } : {}),
    adresse:   clip(info.adresse),
    wilaya_id: wilaya,
    commune:   clip(info.commune),
  }
}

const productLabel = (info: NoestTrackingInfo) =>
  info.produit ?? `Produit de la commande ${info.reference ?? info.tracking}`

const toDeskOption = (d: NoestDesk): DeliveryDesk => ({ code: d.code, name: d.name, commune: d.commune })

/** Bureaux de la wilaya (code `1A`, jamais la clé `01A`). */
async function desksOf(auth: NoestAuth, wilaya: number): Promise<NoestDesk[]> {
  return (await getDesks(auth)).filter((d) => d.wilayaId === wilaya)
}

/** Fenêtre de confirmation : relit le colis d'origine et les bureaux. N'écrit rien. */
export async function previewNoestOperation(
  auth:   NoestAuth,
  type:   DeliveryOperationType,
  target: OperationTarget,
): Promise<OperationPreview> {
  const info   = await originalOrder(auth, target.externalParcelId)
  const fields = originalFields(info)
  const plan   = PLAN[type]
  const preview: OperationPreview = {
    products:             [{ productId: info.tracking, name: productLabel(info), sku: null }],
    preselectedProductId: info.tracking,
    // Grille des frais d'échange et de livraison non documentée : aucune estimation.
    estimatedFees:        null,
    ...(type === 'EXCHANGE' || type === 'REPAIR_RESEND' ? { amountLocked: true } : {}),
  }
  if (!plan.modeChoice) return preview

  let desks: NoestDesk[] | null
  try {
    desks = await desksOf(auth, fields.wilaya_id)
  } catch {
    desks = null // liste indisponible : domicile, la création reste possible
  }
  const note = desks === null
    ? `Liste des bureaux ${NOEST_CARRIER} indisponible : livraison à domicile. Réessayez plus tard pour un stop desk.`
    : desks.length > 0
      ? `Stop desk proposé : choisissez le bureau ${NOEST_CARRIER} de la wilaya ${fields.wilaya_id}, ou passez à domicile.`
      : `Aucun bureau ${NOEST_CARRIER} dans la wilaya ${fields.wilaya_id} : livraison à domicile.`
  return {
    ...preview,
    deliveryMode: {
      value:    desks && desks.length > 0 ? 'STOP_DESK' : 'HOME',
      detected: true,
      fees:     { HOME: null, STOP_DESK: null },
      desks:    (desks ?? []).map(toDeskOption),
      desk:     desks?.length === 1 ? desks[0].code : null,
      note,
    },
  }
}

/** Bureau choisi, revérifié : existe chez NOEST (champ `code`) et appartient à la wilaya. */
async function checkedStation(auth: NoestAuth, stationCode: string | null | undefined, wilaya: number): Promise<string> {
  const code = stationCode?.trim().toUpperCase() ?? ''
  if (!code) throw new OperationInputError('Choisissez le bureau stop desk, ou passez à domicile.')
  const desk = (await getDesks(auth)).find((d) => d.code === code)
  if (!desk) throw new OperationInputError(`Bureau ${NOEST_CARRIER} inconnu : choisissez-en un dans la liste.`)
  if (desk.wilayaId !== wilaya) {
    throw new OperationInputError(`Ce bureau ${NOEST_CARRIER} n’est pas dans la wilaya du client (${wilaya}).`)
  }
  return desk.code
}

/** Relit le colis d'origine et construit la commande à créer, sans rien créer. */
export async function buildNoestOperation(
  auth:         NoestAuth,
  type:         DeliveryOperationType,
  input:        OperationInput,
  selfValidate: boolean,
): Promise<NoestOperationRequest> {
  const plan = PLAN[type]
  if ((type === 'EXCHANGE' || type === 'REPAIR_RESEND') && input.amount !== 0) {
    throw new OperationInputError(`${NOEST_CARRIER} n’encaisse rien pour cette opération : indiquez un montant de 0 DA.`)
  }
  // Remboursement : `amount` est rendu par le marchand lui-même (étape
  // manuelle) ; NOEST reçoit toujours `montant` 0, jamais `remboursement: 1`.

  const info   = await originalOrder(auth, input.externalParcelId)
  const fields = originalFields(info)
  const stopDesk: 0 | 1 = plan.modeChoice && input.deliveryMode === 'STOP_DESK' ? 1 : 0
  const station = stopDesk === 1 ? await checkedStation(auth, input.stationCode, fields.wilaya_id) : null

  return {
    role:     plan.role,
    validate: !selfValidate,
    order: {
      reference: noestReference(input.claimId, type),
      ...fields,
      montant:   0,
      produit:   clip(input.catalogProduct?.name ?? productLabel(info)),
      remarque:  clip(`Flowmerce – réclamation ${input.claimId.slice(-10).toUpperCase()} (${plan.label})`),
      type_id:   plan.type,
      stop_desk: stopDesk,
      ...(station ? { station_code: station } : {}),
    },
  }
}

/** Référence stable et unique par réclamation et par opération (au moins 5 caractères). */
export function noestReference(claimId: string, type: DeliveryOperationType): string {
  return clip(`FLW-${claimId.trim()}-${PLAN[type].suffix}`)
}

/**
 * create/order seulement. Le colis est rendu « à valider » : le code métier
 * l'enregistre en base PUIS appelle `validateNoestParcel` si `validate`. Lève.
 */
export async function createNoestOperation(auth: NoestAuth, request: NoestOperationRequest): Promise<CreatedOperation> {
  const { tracking } = await createOrder(auth, request.order)
  return {
    parcels: [{
      role:               request.role,
      externalParcelId:   tracking,
      trackingNumber:     tracking,
      initialState:       NOEST_PENDING_VALIDATION_EVENT,
      awaitingValidation: request.validate,
    }],
    deliveryPrice: null,
    returnPrice:   null,
  }
}

/** valid/order ; « déjà validée » : succès. Renvoie l'état à enregistrer. Lève. */
export async function validateNoestParcel(auth: NoestAuth, tracking: string): Promise<string> {
  await validateOrder(auth, tracking)
  return NOEST_VALIDATED_EVENT
}
