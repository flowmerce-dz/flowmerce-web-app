// lib/delivery/ecom-delivery/operations.ts — Flowmerce
//
// Opérations logistiques chez E-com Delivery, pour lib/delivery/operations.ts
// (docs/livraison/ecom-delivery-api.md). Serveur uniquement.
//
//   Exchange → EXCHANGE       POST /colis, `echange: 1` : UN colis (NEW), le
//                             livreur remet le nouveau produit et reprend
//                             l'ancien ; le marchand confirme « Produit reçu »
//                             (adapter.parcelManualSteps)
//   Repair   → REPAIR_RESEND  POST /colis, `echange: 0` : colis NEW
//   Remboursement et réparation étape 1 : aucun enlèvement chez le client dans
//   l'API (`/ramassage` est un passage chez le MARCHAND) : étapes manuelles
//   (adapter.manualSteps), jamais d'appel ici.
//
// `total` : montant encaissé auprès du client, TOUT compris. E-com Delivery
// n'ajoute rien : ses frais sont retirés au marchand. « À la charge du client »
// préremplit donc le montant avec le tarif de livraison.
//
// Montant minimum : si `GET /test` répond `colis_0da: false`, `total` ne peut
// pas descendre sous le tarif de livraison de la wilaya pour le mode choisi,
// SANS exemption, même pour un échange. Annoncé dans la fenêtre, contrôlé
// avant l'envoi, et le refus du transporteur (`total_insuffisant`) est traduit.
//
// Destinataire : l'API ne renvoie pas l'adresse du colis d'origine. Nom et
// téléphone viennent de la réclamation (préremplis, à vérifier) ; l'adresse
// est saisie, à domicile seulement.
//
// Commune : en stop desk, celle du colis est celle du BUREAU. Un colis
// d'origine en stop desk renvoyé à domicile demande donc au marchand la
// commune du client.
//
// `id_externe` : référence stable et unique par réclamation et par opération,
// en 20 caractères au plus. E-com Delivery n'empêche pas deux colis de la
// porter : l'opération est cherchée sous cette référence avant toute relance.
//
// Compte avec stock (`GET /test`, `stock: true`) : chaque colis doit porter une
// référence du catalogue E-com Delivery, dont la lecture n'est pas documentée.
// Ces opérations y sont refusées clairement, avant toute écriture.

import { createHash } from 'node:crypto'
import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import type {
  CreatedOperation,
  DeliveryDesk,
  DeliveryMode,
  OperationInput,
  OperationPreview,
  OperationTarget,
} from '@/lib/delivery/types'
import {
  createEcomParcel,
  ECOM_CARRIER,
  EcomError,
  findEcomParcelsByExternalId,
  getEcomAccount,
  getEcomCommunes,
  getEcomDesks,
  getEcomParcel,
  getEcomTariff,
  type EcomAccount,
  type EcomAuth,
  type EcomDesk,
  type EcomParcel,
  type EcomParcelInput,
  type EcomTariff,
} from './client'
import { ECOM_CONFIRMED_STATE, ECOM_PENDING_STATE, ecomCurrentState, isEcomDeleted, isEcomExchangeReturn } from './states'

/** Limites de POST /colis. */
export const ECOM_MAX_AMOUNT = 150_000
const NAME_MAX    = 60
const ADDRESS_MAX = 100
const ARTICLE_MAX = 255
const NOTE_MAX    = 255

const SUFFIX = { EXCHANGE: 'ECH', REPAIR_RESEND: 'REN' } as const
const LABEL  = { EXCHANGE: 'échange', REPAIR_RESEND: 'renvoi après réparation' } as const
type EcomOperationType = keyof typeof SUFFIX

const automatic = (type: DeliveryOperationType): type is EcomOperationType => type in SUFFIX

const MANUAL = `Créez cette opération vous-même dans votre espace ${ECOM_CARRIER}.`
const fmtDa  = (n: number) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} DA`

const belowMinimum = (minimum: number): string =>
  `Votre compte ${ECOM_CARRIER} n’accepte pas ce montant : encaissez au moins ${fmtDa(minimum)} pour cette livraison, `
  + `ou demandez à ${ECOM_CARRIER} d’autoriser les colis à 0 DA.`

/** Message affichable pour une erreur E-com Delivery (jamais la KEY ni le Token). */
export function ecomErrorMessage(err: unknown, phase: 'read' | 'create'): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof EcomError)) return 'Une erreur est survenue. Réessayez.'
  switch (err.apiCode) {
    case 'fournisseur_bloque':
      return `Votre compte ${ECOM_CARRIER} est bloqué : aucun colis ne peut être créé. Contactez ${ECOM_CARRIER}.`
    case 'fournisseur_non_tarife':
      return `Aucun tarif n’est configuré sur votre compte ${ECOM_CARRIER}. Contactez ${ECOM_CARRIER}.`
    case 'total_insuffisant':
      if (err.minimum !== undefined) return belowMinimum(err.minimum)
      break
  }
  switch (err.code) {
    case 'unauthorized': return `KEY ou Token ${ECOM_CARRIER} refusé. Reconnectez ${ECOM_CARRIER} dans Intégration livraison.`
    case 'rate_limited': return `Quota de requêtes ${ECOM_CARRIER} atteint. Réessayez dans une minute.`
    case 'unreachable':  return `${ECOM_CARRIER} est injoignable. Réessayez.`
    case 'timeout':
      return phase === 'create'
        ? `${ECOM_CARRIER} n’a pas répondu à temps. Statut incertain, vérification en cours.`
        : `${ECOM_CARRIER} n’a pas répondu à temps. Réessayez.`
    case 'search_incomplete':
      return `${ECOM_CARRIER} n’a pas pu terminer la recherche anti-doublon. Statut incertain.`
    case 'unexpected':
      if (err.detail) return `${ECOM_CARRIER} a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `${ECOM_CARRIER} a refusé la demande (HTTP ${err.status}).`
      return `Réponse inattendue de ${ECOM_CARRIER}. Réessayez.`
  }
}

/** Téléphone algérien au format demandé (0XXXXXXXXX, 9 chiffres pour un fixe) ; null sinon. */
export function ecomPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00213')) d = `0${d.slice(5)}`
  else if (d.startsWith('213') && d.length >= 11) d = `0${d.slice(3)}`
  return /^0[5-7]\d{8}$/.test(d) || /^0[2-4]\d{7}$/.test(d) ? d : null
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/**
 * Référence stable et unique par réclamation et par opération, en 20
 * caractères (`id_externe`) : `FLW-` + 12 caractères tirés de l'empreinte de
 * l'identifiant de la réclamation (60 bits) + `-ECH` ou `-REN`. L'identifiant
 * lui-même est trop long.
 */
export function ecomReference(claimId: string, type: EcomOperationType): string {
  const digest = createHash('sha256').update(claimId.trim()).digest()
  const code = Array.from(digest.subarray(0, 12), (b) => BASE32[b & 31]).join('')
  return `FLW-${code}-${SUFFIX[type]}`
}

// ── Lecture ──────────────────────────────────────────────────────────────────

/** Colis d'origine relu, avec sa wilaya ; illisible : aucune création automatique. */
async function originalParcel(auth: EcomAuth, tracking: string): Promise<{ parcel: EcomParcel; wilaya: number }> {
  const parcel = await getEcomParcel(auth, tracking)
  if (!parcel) throw new OperationInputError(`Colis d’origine ${tracking} introuvable chez ${ECOM_CARRIER}. ${MANUAL}`)
  const wilaya = parcel.wilayaId
  if (wilaya === null || !Number.isInteger(wilaya) || wilaya < 1 || wilaya > 58) {
    throw new OperationInputError(`Wilaya du colis d’origine inconnue chez ${ECOM_CARRIER}. ${MANUAL}`)
  }
  return { parcel, wilaya }
}

/** Commune du CLIENT, connue seulement si le colis d'origine était à domicile. */
const customerCommune = (parcel: EcomParcel): string | null => (parcel.stopDesk === false ? parcel.commune : null)

const productLabel = (parcel: EcomParcel): string =>
  (parcel.article ?? `Produit de la commande ${parcel.externalId ?? parcel.tracking}`).slice(0, ARTICLE_MAX)

function refuseStock(account: EcomAccount): void {
  if (account.stock === true) {
    throw new OperationInputError(
      `Votre compte ${ECOM_CARRIER} gère un stock : Flowmerce ne peut pas choisir l’article à envoyer. ${MANUAL}`,
    )
  }
}

/** Montant minimum pour ce mode, en DA ; null : aucun (colis à 0 DA autorisés, ou tarif absent ou à 0). */
function minimumFor(account: EcomAccount, tariff: EcomTariff | null, mode: DeliveryMode): number | null {
  if (account.zeroAmount !== false || !tariff) return null
  const fee = mode === 'STOP_DESK' ? tariff.stopDesk : tariff.home
  return fee !== null && fee > 0 ? fee : null
}

/** Liste indicative : indisponible, la fenêtre s'ouvre quand même. */
const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null)

const toDeskOption = (d: EcomDesk): DeliveryDesk => ({ code: d.code, name: d.name, commune: d.commune })

/** Phrase de la fenêtre sur les montants minimums ; null : aucun minimum. */
function minimumNote(account: EcomAccount, tariff: EcomTariff | null): string | null {
  const home = minimumFor(account, tariff, 'HOME')
  const desk = minimumFor(account, tariff, 'STOP_DESK')
  const amounts = [home ? `${fmtDa(home)} à domicile` : null, desk ? `${fmtDa(desk)} en stop desk` : null].filter(Boolean)
  return amounts.length > 0
    ? `Votre compte n’accepte pas les colis à 0 DA : encaissez au moins ${amounts.join(', ')}.`
    : null
}

/**
 * Fenêtre de confirmation : relit le colis d'origine, le compte, les tarifs,
 * les bureaux de la wilaya et, si la commune du client est inconnue, ses
 * communes. N'écrit rien.
 */
export async function previewEcomOperation(
  auth:   EcomAuth,
  type:   DeliveryOperationType,
  target: OperationTarget,
): Promise<OperationPreview> {
  if (!automatic(type)) throw new OperationInputError(`Cette opération n’est pas disponible chez ${ECOM_CARRIER}.`)
  const { parcel, wilaya } = await originalParcel(auth, target.externalParcelId)
  const [account, tariff, desks, communes] = await Promise.all([
    getEcomAccount(auth),
    orNull(getEcomTariff(auth, wilaya)),
    orNull(getEcomDesks(auth, wilaya)),
    customerCommune(parcel) ? null : orNull(getEcomCommunes(auth, wilaya)),
  ])
  refuseStock(account)

  const hasDesks = !!desks && desks.length > 0
  const mode: DeliveryMode = parcel.stopDesk && hasDesks ? 'STOP_DESK' : 'HOME'
  // Tarif à 0 : non renseigné chez E-com Delivery, jamais affiché « 0 DA ».
  const fees = { HOME: tariff?.home || null, STOP_DESK: tariff?.stopDesk || null }
  const originalDesk = desks?.find((d) => d.code === parcel.deskCode)?.code ?? null
  const notes = [
    desks === null ? `Liste des bureaux ${ECOM_CARRIER} indisponible : livraison à domicile. Réessayez plus tard pour un stop desk.`
      : !hasDesks ? `Aucun bureau ${ECOM_CARRIER} dans la wilaya ${wilaya} : livraison à domicile.`
      : parcel.stopDesk === null ? 'Mode du colis d’origine inconnu : vérifiez.'
      : `Prérempli avec le mode du colis d’origine (${parcel.stopDesk ? 'stop desk' : 'à domicile'}).`,
    !customerCommune(parcel) && !communes?.length
      ? `Liste des communes ${ECOM_CARRIER} indisponible : livraison à domicile impossible pour le moment.` : null,
    minimumNote(account, tariff),
  ]
  return {
    products:             [{ productId: parcel.tracking, name: productLabel(parcel), sku: null }],
    preselectedProductId: parcel.tracking,
    estimatedFees:        fees[mode],
    // L'adresse n'est pas communiquée par l'API ; la fenêtre ne la demande qu'à domicile.
    recipientRequired:    true,
    deliveryMode: {
      value:    mode,
      detected: parcel.stopDesk !== null,
      fees,
      desks:    (desks ?? []).map(toDeskOption),
      desk:     originalDesk ?? (desks?.length === 1 ? desks[0].code : null),
      // Avec des bureaux, la fenêtre ne demande la commune qu'à domicile.
      ...(communes && communes.length > 0 ? { communes: communes.map((name) => ({ name, hasStopDesk: true })) } : {}),
      note:     notes.filter(Boolean).join(' '),
    },
  }
}

// ── Création ─────────────────────────────────────────────────────────────────

/** Bureau choisi, revérifié dans la liste relue : il existe et appartient à la wilaya du client. */
async function checkedDesk(auth: EcomAuth, wilaya: number, stationCode: string | null | undefined): Promise<string> {
  const code = stationCode?.trim().toUpperCase() ?? ''
  if (!code) throw new OperationInputError('Choisissez le bureau stop desk, ou passez à domicile.')
  const desk = (await getEcomDesks(auth, wilaya)).find((d) => d.code.toUpperCase() === code)
  if (!desk) {
    throw new OperationInputError(`Bureau ${ECOM_CARRIER} inconnu ou hors de la wilaya du client : choisissez-en un dans la liste.`)
  }
  return desk.code
}

/** Commune choisie, revérifiée : livrable et dans la wilaya du client. */
async function checkedCommune(auth: EcomAuth, wilaya: number, commune: string | null | undefined): Promise<string> {
  const wanted = commune?.trim()
  if (!wanted) throw new OperationInputError('Choisissez la commune du client, ou passez en stop desk.')
  const found = (await getEcomCommunes(auth, wilaya)).find((c) => c === wanted)
  if (!found) throw new OperationInputError(`Commune non livrée par ${ECOM_CARRIER} dans cette wilaya : choisissez-en une dans la liste.`)
  return found
}

/**
 * Relit le colis d'origine et construit le colis à créer, sans rien créer.
 * `selfConfirm` : le marchand confirme lui-même dans son espace.
 */
export async function buildEcomOperation(
  auth:        EcomAuth,
  type:        DeliveryOperationType,
  input:       OperationInput,
  selfConfirm: boolean,
): Promise<EcomParcelInput> {
  if (!automatic(type)) throw new OperationInputError(`Cette opération n’est pas disponible chez ${ECOM_CARRIER}.`)
  if (!Number.isFinite(input.amount) || input.amount < 0) throw new OperationInputError('Montant à encaisser invalide.')
  if (input.amount > ECOM_MAX_AMOUNT) {
    throw new OperationInputError(`Montant à encaisser trop élevé : ${ECOM_CARRIER} accepte ${fmtDa(ECOM_MAX_AMOUNT)} au plus.`)
  }
  const r = input.recipient
  const name = r ? `${r.firstName} ${r.lastName}`.trim() : ''
  if (!r || !name || !r.phone) throw new OperationInputError('Renseignez le prénom, le nom et le téléphone du destinataire.')
  if (name.length > NAME_MAX) throw new OperationInputError(`Nom du destinataire trop long : ${NAME_MAX} caractères au plus.`)
  const phone = ecomPhone(r.phone)
  if (!phone) throw new OperationInputError('Téléphone du destinataire invalide.')

  const { parcel, wilaya } = await originalParcel(auth, input.externalParcelId)
  const mode: DeliveryMode = input.deliveryMode ?? (parcel.stopDesk ? 'STOP_DESK' : 'HOME')
  const address = r.address?.trim() ?? ''
  if (mode === 'HOME') {
    if (!address) throw new OperationInputError('Renseignez l’adresse du client, ou passez en stop desk.')
    if (address.length > ADDRESS_MAX) throw new OperationInputError(`Adresse trop longue : ${ADDRESS_MAX} caractères au plus.`)
  }

  const [account, destination] = await Promise.all([
    getEcomAccount(auth),
    mode === 'STOP_DESK'
      ? checkedDesk(auth, wilaya, input.stationCode).then((code_stopdesk) => ({ code_stopdesk }))
      : Promise.resolve(customerCommune(parcel) ?? checkedCommune(auth, wilaya, input.commune))
          .then((commune) => ({ commune, adresse: address })),
  ])
  refuseStock(account)
  if (account.zeroAmount === false) {
    // Tarifs illisibles : le transporteur tranchera (`total_insuffisant`).
    const minimum = minimumFor(account, await orNull(getEcomTariff(auth, wilaya)), mode)
    if (minimum !== null && input.amount < minimum) throw new OperationInputError(belowMinimum(minimum))
  }

  return {
    nom_complet:      name,
    mobile_1:         phone,
    id_wilaya:        wilaya,
    ...destination,
    article:          productLabel(parcel),
    quantite:         input.quantity,
    total:            input.amount,
    stopdesk:         mode === 'STOP_DESK' ? 1 : 0,
    echange:          type === 'EXCHANGE' ? 1 : 0,
    note_fournisseur: `Flowmerce – réclamation ${input.claimId.slice(-10).toUpperCase()} (${LABEL[type]})`.slice(0, NOTE_MAX),
    id_externe:       ecomReference(input.claimId, type),
    confirmee:        selfConfirm ? 0 : 1,
  }
}

/** Crée le colis. Lève un `EcomError`. */
export async function createEcomOperation(auth: EcomAuth, request: EcomParcelInput): Promise<CreatedOperation> {
  const { tracking, fee } = await createEcomParcel(auth, request)
  return {
    parcels: [{
      role:             'NEW',
      externalParcelId: tracking,
      trackingNumber:   tracking,
      initialState:     request.confirmee === 1 ? ECOM_CONFIRMED_STATE : ECOM_PENDING_STATE,
    }],
    deliveryPrice: fee,
    returnPrice:   null,
  }
}

/**
 * Opération déjà créée sous cette référence (`id_externe`). Écartés : le colis
 * « BIZ » qu'E-com Delivery génère pour le retour d'un échange, et un colis
 * supprimé par le marchand (rien n'est parti : il peut recommencer). Plusieurs
 * colis : `OperationInputError`, le marchand vérifie. Lève un `EcomError`.
 */
export async function findExistingEcomOperation(
  auth:      EcomAuth,
  reference: string,
  options:   { signal?: AbortSignal } = {},
): Promise<CreatedOperation | null> {
  const own = (await findEcomParcelsByExternalId(auth, reference, options))
    .filter((p) => ![p.situation, p.logistic].some((l) => isEcomExchangeReturn(l) || isEcomDeleted(l)))
  if (own.length === 0) return null
  if (own.length > 1) {
    throw new OperationInputError(
      `Plusieurs colis portent déjà la référence ${reference} chez ${ECOM_CARRIER}. Vérifiez dans votre espace ${ECOM_CARRIER}.`,
    )
  }
  const [p] = own
  return {
    parcels:       [{ role: 'NEW', externalParcelId: p.tracking, trackingNumber: p.tracking, initialState: ecomCurrentState(p) }],
    deliveryPrice: null,
    returnPrice:   null,
  }
}
