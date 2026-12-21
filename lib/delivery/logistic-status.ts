// lib/delivery/logistic-status.ts — Flowmerce
//
// Statut logistique d'une opération, calculé à partir de ses colis, puis
// statut logistique d'une réclamation (badge, suivi client). Fonctions pures ;
// l'étape d'un colis vient de l'adaptateur de son transporteur, donc serveur
// uniquement (côté client, n'importer que les types).
//
// Règles (une seule source) :
//   · Échange terminé       : nouveau colis livré ET colis retour revenu chez le marchand.
//                             Transporteur dont le colis retour peut rester inconnu
//                             (`exchangeReturnOptional`) et aucun colis retour :
//                             nouveau colis livré.
//   · Remboursement terminé : colis retour revenu chez le marchand.
//   · Remboursement / récupération (REPAIR_PICKUP) en échec : TOUS les colis
//                             retour à l'étape FAILED (annulé, perdu, échec,
//                             ex. MDM : colis archivé avant la récupération).
//                             Sans cette règle, l'opération restait « en
//                             cours » indéfiniment (le suivi s'arrête sur un
//                             colis FAILED).
//   · Réparation            : étape 1 (REPAIR_PICKUP) terminée quand le produit
//                             est revenu chez le marchand ; réparation terminée
//                             quand le colis de renvoi (REPAIR_RESEND) est livré.
//   · Échec                 : `isReturn: true` ou étape FAILED (annulé, abandonné…)
//                             sur le nouveau colis (échange) ou sur le colis de
//                             renvoi (réparation).
//   · État inconnu          : compte comme « en cours », ne casse rien.
//   · Étape manuelle        : « à faire » (CREATED) jusqu'à la confirmation du
//                             marchand, puis terminée. Aucun colis.
//   · Colis + étape manuelle (`parcelManualSteps`, ex. remboursement Ecotrack :
//                             enlèvement, puis argent rendu par le marchand) :
//                             suivi par ses colis, jamais terminé avant la
//                             confirmation du marchand ; terminé dès qu'elle
//                             est faite.

import type {
  DeliveryManualStep,
  DeliveryOperationRequestStatus,
  DeliveryOperationType,
  DeliveryParcelRole,
  DeliveryProvider,
} from '@prisma/client'
import { DELIVERY_ADAPTERS } from './adapters'
import type { ParcelPhase } from './types'

export type LogisticStatus = 'CREATED' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED'

export const LOGISTIC_STATUSES: readonly LogisticStatus[] = ['CREATED', 'IN_PROGRESS', 'COMPLETED', 'FAILED']

export function isLogisticStatus(v: unknown): v is LogisticStatus {
  return typeof v === 'string' && (LOGISTIC_STATUSES as readonly string[]).includes(v)
}

export interface ParcelState {
  role:         DeliveryParcelRole
  rawStateName: string | null
  isReturn:     boolean
}

/**
 * Étape d'un colis selon son transporteur (table propre à chaque adaptateur).
 * `role` : sens du colis, pour les transporteurs qui en tiennent compte.
 */
export function parcelPhase(provider: DeliveryProvider, rawStateName: string | null, role?: DeliveryParcelRole): ParcelPhase {
  return DELIVERY_ADAPTERS[provider].parcelPhase(rawStateName, role)
}

/** Statut logistique d'une opération créée chez le transporteur. */
export function computeLogisticStatus(
  provider: DeliveryProvider,
  type:     DeliveryOperationType,
  parcels:  readonly ParcelState[],
): LogisticStatus {
  const withPhase = parcels.map((p) => ({ ...p, phase: parcelPhase(provider, p.rawStateName, p.role) }))
  const outbound  = withPhase.filter((p) => p.role === 'NEW')
  const inbound   = withPhase.filter((p) => p.role === 'RETURN')

  const delivered = (list: typeof withPhase) => list.length > 0 && list.every((p) => p.phase === 'DELIVERED')
  const backHome  = (list: typeof withPhase) => list.length > 0 && list.every((p) => p.phase === 'BACK_TO_VENDOR')
  const failed    = (p: (typeof withPhase)[number]) => p.isReturn || p.phase === 'FAILED'

  switch (type) {
    case 'EXCHANGE': {
      if (outbound.some(failed)) return 'FAILED'
      const returnTracked = inbound.length > 0 || !DELIVERY_ADAPTERS[provider].exchangeReturnOptional
      if (delivered(outbound) && (returnTracked ? backHome(inbound) : true)) return 'COMPLETED'
      break
    }
    case 'REFUND':
    case 'REPAIR_PICKUP':
      if (backHome(inbound)) return 'COMPLETED'
      if (inbound.length > 0 && inbound.every((p) => p.phase === 'FAILED')) return 'FAILED'
      break
    case 'REPAIR_RESEND':
      if (outbound.some(failed)) return 'FAILED'
      if (delivered(outbound)) return 'COMPLETED'
      break
  }

  return withPhase.every((p) => p.phase === 'CREATED') ? 'CREATED' : 'IN_PROGRESS'
}

/** Statut d'une étape manuelle : à faire, ou terminée une fois confirmée par le marchand. */
export function manualLogisticStatus(confirmedAt: Date | string | null): LogisticStatus {
  return confirmedAt ? 'COMPLETED' : 'CREATED'
}

/**
 * Statut d'une opération qui a des colis ET, éventuellement, une étape
 * manuelle après eux (`parcelManualSteps`) : terminée seulement une fois
 * l'étape confirmée ; avant, au plus « en cours ». Sans étape : `fromParcels`.
 */
export function withManualStep(
  fromParcels: LogisticStatus,
  manualStep:  DeliveryManualStep | null | undefined,
  confirmedAt: Date | string | null | undefined,
): LogisticStatus {
  if (!manualStep) return fromParcels
  if (confirmedAt) return 'COMPLETED'
  return fromParcels === 'COMPLETED' ? 'IN_PROGRESS' : fromParcels
}

// ── Statut d'une réclamation ─────────────────────────────────────────────────

export type ClaimLogisticsKey =
  | 'REQUEST_PENDING'
  | 'REQUEST_FAILED'
  | 'REQUEST_UNCERTAIN'
  | 'CREATED'
  | 'IN_PROGRESS'
  | 'REPAIR_RETURNED'
  | 'COMPLETED'
  | 'FAILED'

export interface ClaimLogistics {
  key:   ClaimLogisticsKey
  label: string
  tone:  'neutral' | 'info' | 'warning' | 'success' | 'danger'
  /** Opération retenue pour ce statut. */
  type:  DeliveryOperationType
}

export interface OperationSummary {
  type:           DeliveryOperationType
  requestStatus:  DeliveryOperationRequestStatus
  logisticStatus: string | null
  /** Étape faite par le marchand ; absente ou null : suivie chez le transporteur. */
  manualStep?:    DeliveryManualStep | null
}

/** Étape manuelle pas encore confirmée : ce que le marchand doit faire. */
export const MANUAL_STEP_TODO_LABELS: Record<DeliveryManualStep, string> = {
  REFUND_PAID:      'Remboursement à effectuer',
  PRODUCT_RECEIVED: 'Produit à recevoir',
}

const COMPLETED_LABEL: Record<DeliveryOperationType, string> = {
  EXCHANGE:      'Échange terminé',
  REFUND:        'Remboursement terminé',
  REPAIR_PICKUP: 'Produit récupéré',
  REPAIR_RESEND: 'Réparation terminée',
}

// Ordre de priorité : la dernière étape engagée porte le statut de la réclamation.
const PRIORITY: DeliveryOperationType[] = ['REPAIR_RESEND', 'REPAIR_PICKUP', 'EXCHANGE', 'REFUND']

/** Statut logistique d'une réclamation, ou null si aucune opération. */
export function claimLogistics(operations: readonly OperationSummary[]): ClaimLogistics | null {
  const op = PRIORITY.map((t) => operations.find((o) => o.type === t)).find(Boolean)
  if (!op) return null
  const type = op.type

  if (op.requestStatus === 'PENDING') return { key: 'REQUEST_PENDING', label: 'Création en cours', tone: 'neutral', type }
  if (op.requestStatus === 'FAILED')  return { key: 'REQUEST_FAILED',  label: 'Création échouée',  tone: 'danger',  type }
  if (op.requestStatus === 'UNKNOWN') return { key: 'REQUEST_UNCERTAIN', label: 'Statut incertain', tone: 'warning', type }

  const status = isLogisticStatus(op.logisticStatus) ? op.logisticStatus : 'CREATED'
  // Étape du marchand encore à faire, sauf si les colis ont échoué : un
  // remboursement dont le produit n'a jamais été récupéré n'est pas « à
  // effectuer ».
  if (op.manualStep && status !== 'COMPLETED' && status !== 'FAILED') {
    return { key: 'CREATED', label: MANUAL_STEP_TODO_LABELS[op.manualStep], tone: 'warning', type }
  }
  switch (status) {
    case 'CREATED':     return { key: 'CREATED',     label: 'Opération créée', tone: 'info', type }
    case 'IN_PROGRESS': return { key: 'IN_PROGRESS', label: 'En cours',        tone: 'info', type }
    case 'FAILED':
      // Remboursement, récupération : aucun colis n'allait vers le client.
      return type === 'REFUND' || type === 'REPAIR_PICKUP'
        ? { key: 'FAILED', label: 'Récupération échouée', tone: 'danger', type }
        : { key: 'FAILED', label: 'Échec de livraison',   tone: 'danger', type }
    case 'COMPLETED':
      return type === 'REPAIR_PICKUP'
        ? { key: 'REPAIR_RETURNED', label: 'Produit récupéré, à renvoyer', tone: 'warning', type }
        : { key: 'COMPLETED', label: COMPLETED_LABEL[type], tone: 'success', type }
  }
}

export const OPERATION_TYPE_LABELS: Record<DeliveryOperationType, string> = {
  EXCHANGE:      'Échange',
  REFUND:        'Remboursement',
  REPAIR_PICKUP: 'Réparation : récupération',
  REPAIR_RESEND: 'Réparation : renvoi',
}
