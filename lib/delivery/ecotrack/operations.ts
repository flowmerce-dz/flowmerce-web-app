// lib/delivery/ecotrack/operations.ts — Flowmerce
//
// Opérations logistiques chez une société Ecotrack, pour
// lib/delivery/operations.ts. Serveur uniquement.
//
//   Exchange → EXCHANGE        create/order `type` 2 (Echange) +
//                              `produit_a_recuperer` (ancien produit),
//                              `montant` = montant choisi par le marchand.
//   Refund   → REFUND          create/order `type` 3 (PICKUP), `montant` 0 :
//                              le livreur récupère le produit. SENS DE PICKUP
//                              À CONFIRMER avec Ecotrack (la doc ne définit
//                              pas ce type). L'argent est rendu par le
//                              marchand lui-même : étape manuelle REFUND_PAID
//                              après le colis (adapter.parcelManualSteps).
//   Repair   → REPAIR_PICKUP   create/order `type` 3 (PICKUP), `montant` 0 —
//                              à confirmer, comme ci-dessus.
//            → REPAIR_RESEND   create/order `type` 1 (Livraison), `montant` 0.
//
// Validation : après create/order, la commande reste « Prêt à expédier »
// jusqu'à valid/order. Par défaut, valid/order est appelé aussitôt
// (`ask_collection` = 1). Réglage du marchand « Je valide moi-même dans
// Ecotrack » : aucun appel, le colis affiche « À valider dans Ecotrack ».
// Un échec de valid/order ne défait pas la commande (elle existe chez la
// société) : le colis est enregistré « À valider dans Ecotrack ».
//
// Destinataire : celui du colis d'origine, relu par get/orders?tracking=
// (données client NON masquées) : `client`, `phone`, `phone_2`, `adresse`,
// `commune` (nom), `wilaya_id`. Ils ne font que transiter ; rien n'est
// journalisé.
//
// Commune : reprise du colis si get/orders la renvoie. Sinon (Anderson :
// `commune_id` seulement, intraduisible car get/communes n'a pas
// d'identifiant), le marchand la choisit parmi les communes actives de la
// wilaya ; en stop desk, celles qui ont un bureau. Le choix est revérifié
// avant la création. Jamais déduite de `commune_id` ni de l'adresse.
//
// Mode de livraison (`stop_desk`) : lu dans get/orders quand la société le
// renvoie (Anderson ; non documenté). Sinon, il est lu par get/orders/status (champs `desk_commune`, `desk_address`, `desk_phone`,
// `desk_map_link` : renseignés → stop desk (1), sinon domicile (0)). La
// fenêtre de confirmation le propose prérempli ; le marchand peut le changer
// (domicile / stop desk) et son choix est envoyé tel quel. Lectures en échec :
// « domicile » prérempli, avec l'avertissement « mode non détecté, vérifiez ».
// Le bureau n'est pas choisi : aucun identifiant de bureau n'est documenté à
// la création, la société le déduit de `commune` / `code_wilaya`.
//
// Commande d'origine archivée : exclue de get/orders (doc), donc illisible ;
// l'opération est refusée avec un message, rien n'est créé.

import type { DeliveryOperationType, DeliveryParcelRole } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import { log } from '@/lib/logger'
import {
  communesForMode,
  type CreatedOperation,
  type DeliveryMode,
  type OperationInput,
  type OperationPreview,
  type OperationTarget,
} from '@/lib/delivery/types'
import {
  createOrder,
  ECOTRACK_ORDER_TYPE,
  EcotrackError,
  getCommunes,
  getFees,
  getOrderByTracking,
  getOrderStopDesk,
  validateOrder,
  type EcotrackAuth,
  type EcotrackCommune,
  type EcotrackFeeKind,
  type EcotrackOrder,
  type EcotrackOrderInput,
} from './client'
import { ECOTRACK_PENDING_VALIDATION_STATUS } from './states'
import { ECOTRACK_ORDER_WINDOW, findOrdersByReference, orderProductsText } from './shipments'

/** Demande préparée par `buildEcotrackOperation`, opaque pour le code métier. */
export interface EcotrackOperationRequest {
  order:    EcotrackOrderInput
  /** Sens du colis créé chez Flowmerce. */
  role:     DeliveryParcelRole
  /** valid/order à appeler aussitôt (réglage « Je valide moi-même » désactivé). */
  validate: boolean
}

/** Message affichable pour une erreur Ecotrack (jamais le token). */
export function ecotrackErrorMessage(err: unknown, phase: 'read' | 'create', fallbackCarrier: string): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof EcotrackError)) return 'Une erreur est survenue. Réessayez.'
  const carrier = err.carrier || fallbackCarrier
  switch (err.code) {
    case 'unauthorized': return `Token ${carrier} refusé. Reconnectez ${carrier} dans Intégration livraison.`
    case 'rate_limited': return `Quota de requêtes ${carrier} atteint. Réessayez dans une minute.`
    case 'unreachable':  return `${carrier} est injoignable. Réessayez.`
    case 'timeout':
      return phase === 'create'
        ? `${carrier} n’a pas répondu à temps. Statut incertain, vérification en cours.`
        : `${carrier} n’a pas répondu à temps. Réessayez.`
    case 'search_incomplete':
      return `${carrier} n'a pas pu terminer la recherche anti-doublon. Statut incertain, vérification en cours.`
    case 'unexpected':
      if (err.detail) return `${carrier} a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `${carrier} a refusé la demande (HTTP ${err.status}).`
      return `Réponse inattendue de ${carrier}. Réessayez.`
  }
}

/** Type Ecotrack, sens du colis et tarif (get/fees) de chaque opération. */
const PLAN: Readonly<Record<DeliveryOperationType, { type: 1 | 2 | 3; role: DeliveryParcelRole; fee: EcotrackFeeKind; label: string }>> = {
  EXCHANGE:      { type: ECOTRACK_ORDER_TYPE.ECHANGE,   role: 'NEW',    fee: 'echnage',   label: 'échange' },
  REFUND:        { type: ECOTRACK_ORDER_TYPE.PICKUP,    role: 'RETURN', fee: 'pickup',    label: 'remboursement' },
  REPAIR_PICKUP: { type: ECOTRACK_ORDER_TYPE.PICKUP,    role: 'RETURN', fee: 'pickup',    label: 'récupération pour réparation' },
  REPAIR_RESEND: { type: ECOTRACK_ORDER_TYPE.LIVRAISON, role: 'NEW',    fee: 'livraison', label: 'renvoi après réparation' },
}

/**
 * Mode du colis d'origine : `stop_desk` de get/orders, à défaut
 * get/orders/status. 1 stop desk, 0 domicile, null s'il n'a pas pu être lu
 * (erreur, réponse sans ce colis). Ne lève pas.
 */
export async function detectOriginalStopDesk(
  auth:  EcotrackAuth,
  order: Pick<EcotrackOrder, 'tracking' | 'stop_desk'>,
): Promise<0 | 1 | null> {
  if (order.stop_desk !== null) return order.stop_desk
  try {
    return await getOrderStopDesk(auth, order.tracking)
  } catch (err) {
    log.warn('delivery.ecotrack_mode_undetected', {
      company: auth.company.key,
      err:     err instanceof EcotrackError ? err.code : 'internal',
      apiCode: err instanceof EcotrackError ? err.apiCode ?? null : null,
    })
    return null
  }
}

const modeOf = (stopDesk: 0 | 1): DeliveryMode => (stopDesk === 1 ? 'STOP_DESK' : 'HOME')
const stopDeskOf = (mode: DeliveryMode): 0 | 1 => (mode === 'STOP_DESK' ? 1 : 0)

/**
 * Téléphone accepté par create/order (« numeric 9–10 chiffres ») : chiffres
 * seuls, indicatif +213 / 00213 remplacé par 0. null s'il ne convient pas.
 */
export function ecotrackPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00213')) d = `0${d.slice(5)}`
  else if (d.startsWith('213') && d.length === 12) d = `0${d.slice(3)}`
  return d.length >= 9 && d.length <= 10 ? d : null
}

const clip = (s: string, max = 255) => (s.length > max ? s.slice(0, max) : s)

/** Commande d'origine relue ; refus explicite si elle n'est plus lisible. */
async function originalOrder(auth: EcotrackAuth, tracking: string): Promise<EcotrackOrder> {
  const order = await getOrderByTracking(auth, tracking)
  if (!order) {
    throw new OperationInputError(
      `Colis d’origine ${tracking} introuvable chez ${auth.company.name} (commande archivée ?). Créez cette opération depuis votre espace ${auth.company.name}.`,
    )
  }
  return order
}

/** Données reprises du colis d'origine, contrôlées avant tout appel de création. */
function originalFields(auth: EcotrackAuth, order: EcotrackOrder) {
  const missing = (what: string) => new OperationInputError(`${what} chez ${auth.company.name}.`)
  if (!order.client) throw missing('Nom du client du colis d’origine inconnu')
  const telephone = ecotrackPhone(order.phone)
  if (!telephone) throw missing('Téléphone du client du colis d’origine inconnu ou invalide')
  if (!order.adresse) throw missing('Adresse du colis d’origine inconnue')
  const wilaya = order.wilaya_id
  if (wilaya === null || !Number.isInteger(wilaya) || wilaya < 1 || wilaya > 58) throw missing('Wilaya du colis d’origine inconnue')
  const telephone2 = ecotrackPhone(order.phone_2)
  return {
    nom_client:  clip(order.client),
    telephone,
    ...(telephone2 && telephone2 !== telephone ? { telephone_2: telephone2 } : {}),
    adresse:     clip(order.adresse),
    code_wilaya: wilaya,
  }
}

/**
 * Communes actives de la wilaya, quand get/orders ne donne pas celle du colis.
 * Liste indisponible ou vide : refus expliqué, rien n'est créé.
 */
async function wilayaCommunes(auth: EcotrackAuth, wilaya: number): Promise<EcotrackCommune[]> {
  const carrier = auth.company.name
  let communes: EcotrackCommune[]
  try {
    communes = await getCommunes(auth, wilaya)
  } catch (err) {
    // Token refusé : message et état « à reconnecter » habituels.
    if (err instanceof EcotrackError && err.code === 'unauthorized') throw err
    log.warn('delivery.ecotrack_communes_unavailable', {
      company: auth.company.key,
      err:     err instanceof EcotrackError ? err.code : 'internal',
      status:  err instanceof EcotrackError ? err.status ?? null : null,
    })
    throw new OperationInputError(
      `${carrier} n’indique pas la commune du colis d’origine, et sa liste des communes est indisponible. Rien n’a été créé. Réessayez dans quelques minutes.`,
    )
  }
  if (communes.length === 0) {
    throw new OperationInputError(
      `${carrier} n’indique pas la commune du colis d’origine et ne propose aucune commune livrable dans la wilaya ${wilaya}. Rien n’a été créé. Créez cette opération depuis votre espace ${carrier}.`,
    )
  }
  return communes
}

/** Commune choisie, revérifiée chez la société ; renvoie le nom exact de sa liste. */
async function checkedCommune(
  auth:   EcotrackAuth,
  wilaya: number,
  mode:   DeliveryMode,
  choice: string | null | undefined,
): Promise<string> {
  const wanted = choice?.trim().normalize('NFC')
  if (!wanted) throw new OperationInputError('Choisissez la commune du client.')
  const communes = await wilayaCommunes(auth, wilaya)
  const isWanted = (c: { name: string }) => c.name.trim().normalize('NFC') === wanted
  const commune = communes.find(isWanted)
  if (!commune) {
    throw new OperationInputError(`${auth.company.name} ne livre pas la commune choisie dans la wilaya ${wilaya}. Choisissez-en une autre.`)
  }
  if (!communesForMode(communes, mode).some(isWanted)) {
    throw new OperationInputError(`${auth.company.name} n’a pas de bureau à ${wanted}. Choisissez une autre commune ou la livraison à domicile.`)
  }
  return commune.name
}

/** Désignation du produit : `products` de la commande, à défaut sa référence. */
const productLabel = (order: EcotrackOrder) =>
  orderProductsText(order) ?? `Produit de la commande ${order.reference ?? order.tracking}`

/** Fenêtre de confirmation : relit le colis d'origine, contrôle sa reprise. N'écrit rien. */
export async function previewEcotrackOperation(
  auth:   EcotrackAuth,
  type:   DeliveryOperationType,
  target: OperationTarget,
): Promise<OperationPreview> {
  const order = await originalOrder(auth, target.externalParcelId)
  const fields = originalFields(auth, order)
  const communes = order.commune ? null : await wilayaCommunes(auth, fields.code_wilaya)
  const detected = await detectOriginalStopDesk(auth, order)
  const value = modeOf(detected ?? 0)
  let fees: Record<DeliveryMode, number | null> = { HOME: null, STOP_DESK: null }
  try {
    const f = await getFees(auth, PLAN[type].fee, fields.code_wilaya)
    fees = { HOME: f.home, STOP_DESK: f.stopDesk }
  } catch {
    // Estimation seulement : « indisponible ».
  }
  const products = [{ productId: order.tracking, name: productLabel(order), sku: null }]
  // Destinataire repris du colis d'origine : rien à saisir (`recipientRequired` absent).
  return {
    products,
    preselectedProductId: order.tracking,
    estimatedFees:        fees[value],
    deliveryMode:         { value, detected: detected !== null, fees, ...(communes ? { communes } : {}) },
  }
}

/** Construit la référence déterministe propre à la réclamation (ex. FLW-CLM123-ECH). */
function claimReference(claimId: string, type: DeliveryOperationType): string {
  // Suffixes distincts par type d'opération pour éviter les collisions chez le transporteur
  // (notamment REFUND vs REPAIR_PICKUP qui utilisaient tous deux -PCK).
  const suffix = type === 'EXCHANGE' ? 'ECH'
    : type === 'REFUND' ? 'RMB'
    : type === 'REPAIR_PICKUP' ? 'PCK'
    : type === 'REPAIR_RESEND' ? 'REN'
    : 'PCK'
  return `FLW-${claimId.toUpperCase()}-${suffix}`
}

/** Relit le colis d'origine et construit la commande à créer, sans rien créer. */
export async function buildEcotrackOperation(
  auth:         EcotrackAuth,
  type:         DeliveryOperationType,
  input:        OperationInput,
  selfValidate: boolean,
): Promise<EcotrackOperationRequest> {
  const plan = PLAN[type]
  let montant = 0
  if (type === 'EXCHANGE') {
    montant = Math.round(input.amount)
    if (!Number.isFinite(montant) || montant < 0) throw new OperationInputError('Montant à encaisser invalide.')
  } else if (type === 'REPAIR_RESEND' && input.amount !== 0) {
    // Renvoi : `montant` 0 (décision validée) ; rien n'est encaissé auprès du client.
    throw new OperationInputError(`Renvoi ${auth.company.name} sans encaissement : indiquez un montant de 0 DA.`)
  }
  // Remboursement et enlèvement : `montant` 0. Le montant d'un remboursement
  // est rendu par le marchand lui-même (étape manuelle), jamais par le livreur.

  const order  = await originalOrder(auth, input.externalParcelId)
  const fields = originalFields(auth, order)
  // Choix du marchand ; à défaut (appelant sans fenêtre), le mode du colis
  // d'origine, domicile s'il n'a pas pu être lu.
  const stopDesk = input.deliveryMode
    ? stopDeskOf(input.deliveryMode)
    : (await detectOriginalStopDesk(auth, order)) ?? 0
  // Commune du colis si la société la donne (un choix reçu est alors ignoré).
  const commune = order.commune
    ? clip(order.commune)
    : await checkedCommune(auth, fields.code_wilaya, modeOf(stopDesk), input.commune)
  const product = clip(input.catalogProduct?.name ?? productLabel(order))
  const ref = input.claimId.slice(-10).toUpperCase()

  // Référence déterministe par réclamation (pas par commande d'origine) pour éviter
  // qu'une deuxième réclamation sur la même commande ne récupère le colis de la première.
  // Aussi, différencie remboursement (REF) et récupération (PCK) qui partageaient
  // le suffixe -PCK.
  const reference = claimReference(input.claimId, type)

  return {
    role:     plan.role,
    validate: !selfValidate,
    order: {
      reference: clip(reference),
      ...fields,
      commune,
      stop_desk: stopDesk,
      montant,
      type:      plan.type,
      produit:   product,
      ...(type === 'EXCHANGE' ? { produit_a_recuperer: clip(productLabel(order)) } : {}),
      remarque:  clip(`Flowmerce – réclamation ${ref} (${plan.label})`),
    },
  }
}

/**
 * Création chez la société : create/order, puis valid/order sauf si le
 * marchand valide lui-même. Lève si la création échoue ; un échec de la
 * seule validation laisse le colis « À valider dans Ecotrack ».
 */
export async function createEcotrackOperation(auth: EcotrackAuth, request: EcotrackOperationRequest): Promise<CreatedOperation> {
  const { tracking } = await createOrder(auth, request.order)
  let validated = false
  if (request.validate) {
    try {
      await validateOrder(auth, tracking, 1)
      validated = true
    } catch (err) {
      log.warn('delivery.ecotrack_validation_failed', {
        company: auth.company.key,
        err:     err instanceof EcotrackError ? err.code : 'internal',
        apiCode: err instanceof EcotrackError ? err.apiCode ?? null : null,
      })
    }
  }
  return {
    parcels: [{
      role:             request.role,
      externalParcelId: tracking,
      trackingNumber:   tracking,
      ...(validated ? {} : { initialState: ECOTRACK_PENDING_VALIDATION_STATUS }),
    }],
    deliveryPrice: null,
    returnPrice:   null,
  }
}

/**
 * Résultat de la recherche d'une opération existante chez Ecotrack.
 * - `found` : l'opération a été trouvée
 * - `notFound` : recherche complète, aucune commande trouvée
 * - `incomplete` : recherche tronquée (limite de pages atteinte), on ne sait pas
 * - `multiple` : plusieurs commandes trouvées (erreur)
 * - `error` : erreur lors de la recherche
 */
export type FindExistingResult =
  | { status: 'found'; operation: CreatedOperation }
  | { status: 'notFound' }
  | { status: 'incomplete'; code: 'search_truncated' }
  | { status: 'multiple'; count: number }
  | { status: 'error'; code: string }

/**
 * Commande déjà créée sous cette `reference` (`FLW-<claimId>-ECH/REN/PCK`) :
 * parcours de get/orders (`findOrdersByReference`) autour de la première
 * demande (`since`), ou sur les 90 derniers jours si elle est plus ancienne
 * que la fenêtre.
 *
 * Renvoie un résultat discriminant entre :
 * - correspondance trouvée (`found`)
 * - absence confirmée après recherche complète (`notFound`)
 * - recherche incomplète (`incomplete`) : ne doit JAMAIS être interprété comme une absence
 * - plusieurs correspondances (`multiple`) : erreur explicite
 * - erreur de recherche (`error`)
 */
export async function findExistingEcotrackOperation(
  auth:      EcotrackAuth,
  type:      DeliveryOperationType,
  reference: string,
  options:   { since: Date; signal?: AbortSignal; now?: Date },
): Promise<FindExistingResult> {
  const now = options.now ?? new Date()
  const recent = now.getTime() - options.since.getTime() < ECOTRACK_ORDER_WINDOW.after * 86_400_000
  const result = await findOrdersByReference(auth, reference, {
    signal:    options.signal,
    now,
    orderDate: recent ? options.since : null,
  })

  if (result.orders.length > 1) {
    return { status: 'multiple', count: result.orders.length }
  }
  if (result.orders.length === 0) {
    if (result.complete) {
      return { status: 'notFound' }
    }
    // Recherche incomplète : on ne peut pas affirmer l'absence
    return { status: 'incomplete', code: 'search_truncated' }
  }

  const order = result.orders[0]
  return {
    status: 'found',
    operation: {
      parcels: [{
        role:             PLAN[type].role,
        externalParcelId: order.tracking,
        trackingNumber:   order.tracking,
        ...(order.status ? { initialState: order.status } : {}),
      }],
      deliveryPrice: null,
      returnPrice:   null,
    }
  }
}
