// lib/delivery/logistics-view.ts — Flowmerce
//
// Données de la section « Logistique » du détail d'une réclamation.
// Serveur uniquement ; le résultat est sérialisable et ne contient ni secret,
// ni donnée client (seulement des identifiants de suivi et des états).

import type { DeliveryManualStep, DeliveryOperationType } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { DELIVERY_ADAPTERS } from './adapters'
import { carrierLabel } from './carrier-label'
import { availableActions, isDeliveryIntegrationActive, isUncertain } from './operations'
import { isDeliveryProvider } from './providers'
import {
  claimLogistics,
  computeLogisticStatus,
  isLogisticStatus,
  manualLogisticStatus,
  OPERATION_TYPE_LABELS,
  parcelPhase,
  withManualStep,
  type ClaimLogistics,
  type LogisticStatus,
} from './logistic-status'
import { PARCEL_PHASE_LABELS } from './types'

export interface ParcelEventView {
  label:      string
  eventType:  string
  isReturn:   boolean | null
  occurredAt: string
}

export interface ParcelView {
  role:           'NEW' | 'RETURN'
  roleLabel:      string
  trackingNumber: string | null
  stateLabel:     string
  /** Nom brut de l'état, affiché tel quel s'il est inconnu. */
  rawStateName:   string | null
  unknownState:   boolean
  isReturn:       boolean
  lastEventAt:    string | null
  events:         ParcelEventView[]
}

export interface OperationView {
  id:             string
  type:           DeliveryOperationType
  typeLabel:      string
  requestStatus:  'PENDING' | 'CREATED' | 'FAILED' | 'UNKNOWN'
  logisticStatus: LogisticStatus | null
  amount:         number
  feePayer:       'VENDOR' | 'CUSTOMER'
  deliveryPrice:  number | null
  returnPrice:    number | null
  errorMessage:   string | null
  createdAt:      string
  completedAt:    string | null
  /**
   * Issue inconnue chez le transporteur (UNKNOWN, ou PENDING abandonnée) :
   * vérification en cours, aucune relance possible.
   */
  uncertain:      boolean
  /** Étape faite par le marchand ; null : suivie chez le transporteur. */
  manualStep:        DeliveryManualStep | null
  manualConfirmedAt: string | null
  /** Le marchand connecté peut confirmer l'étape manuelle maintenant. */
  canConfirm:        boolean
  /**
   * Issue inconnue chez un transporteur sans recherche par référence (NOEST) :
   * ce que le marchand doit vérifier lui-même. null : vérification automatique.
   */
  uncertainNote:     string | null
  /**
   * Colis créé mais pas encore validé, validation par Flowmerce en échec
   * (message dans `errorMessage`) : le marchand peut la relancer seule.
   */
  canRetryValidation: boolean
  parcels:        ParcelView[]
}

export interface ClaimLogisticsView {
  /** Section affichée : action possible ou opération existante. */
  visible:    boolean
  canAct:     boolean
  actions:    DeliveryOperationType[]
  /** Le transporteur du colis a un catalogue consultable (échange vers un autre produit). */
  catalogSearch: boolean
  /** Nom du transporteur du colis d'origine ; null s'il est inconnu. */
  providerName: string | null
  /** Parmi `actions`, celles faites par le marchand (aucun colis créé). */
  manualActions: DeliveryOperationType[]
  /** Les colis créés partent en point relais. */
  stopdeskOnly: boolean
  status:     ClaimLogistics | null
  operations: OperationView[]
}

const ROLE_LABELS: Record<DeliveryOperationType, Record<'NEW' | 'RETURN', string>> = {
  EXCHANGE:      { NEW: 'Nouveau colis',  RETURN: 'Colis retour' },
  REFUND:        { NEW: 'Colis',          RETURN: 'Colis retour' },
  REPAIR_PICKUP: { NEW: 'Colis',          RETURN: 'Colis retour' },
  REPAIR_RESEND: { NEW: 'Colis de renvoi', RETURN: 'Colis retour' },
}

const ORDER: DeliveryOperationType[] = ['EXCHANGE', 'REFUND', 'REPAIR_PICKUP', 'REPAIR_RESEND']

/**
 * `vendorId` : marchand connecté (actions possibles) ; null pour un admin
 * (lecture seule). L'appelant a déjà vérifié l'accès à la réclamation.
 */
export async function getClaimLogisticsView(claimId: string, vendorId: string | null): Promise<ClaimLogisticsView> {
  const claim = await prisma.claim.findUnique({
    where:  { id: claimId },
    select: {
      vendorId: true, status: true, aiDecision: true,
      shipment: { select: { provider: true, externalParcelId: true, verificationStatus: true } },
      deliveryOperations: {
        select: {
          id: true, type: true, provider: true, requestStatus: true, logisticStatus: true, amount: true,
          feePayer: true, deliveryPrice: true, returnPrice: true, errorMessage: true,
          manualStep: true, manualConfirmedAt: true, externalReference: true,
          createdAt: true, updatedAt: true, completedAt: true,
          parcels: {
            orderBy: { createdAt: 'asc' },
            select: {
              role: true, trackingNumber: true, rawStateName: true, isReturn: true, lastEventAt: true,
              events: {
                orderBy: { occurredAt: 'desc' },
                take:    30,
                select:  { eventType: true, stateName: true, isReturn: true, occurredAt: true },
              },
            },
          },
        },
      },
    },
  })
  const empty: ClaimLogisticsView = {
    visible: false, canAct: false, actions: [], catalogSearch: false, providerName: null, manualActions: [],
    stopdeskOnly: false, status: null, operations: [],
  }
  if (!claim) return empty

  const now      = new Date()
  const canAct   = vendorId !== null && claim.vendorId === vendorId
  const provider = isDeliveryProvider(claim.shipment?.provider) ? claim.shipment.provider : null
  const active   = canAct && provider ? await isDeliveryIntegrationActive(vendorId, provider) : false
  const actions  = canAct ? availableActions(claim, active) : []

  const operations: OperationView[] = [...claim.deliveryOperations]
    .sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type))
    .map((op) => {
      // Étape manuelle seule : à faire / faite. Colis (+ étape éventuelle
      // après eux) : statut des colis, terminé seulement une fois l'étape confirmée.
      const logistic = op.requestStatus !== 'CREATED' ? null
        : op.manualStep && op.parcels.length === 0 ? manualLogisticStatus(op.manualConfirmedAt)
        : withManualStep(
            isLogisticStatus(op.logisticStatus) ? op.logisticStatus : computeLogisticStatus(op.provider, op.type, op.parcels),
            op.manualStep,
            op.manualConfirmedAt,
          )
      const opAdapter = DELIVERY_ADAPTERS[op.provider]
      const uncertain = isUncertain(op, now)
      return {
        id:             op.id,
        type:           op.type,
        typeLabel:      OPERATION_TYPE_LABELS[op.type],
        requestStatus:  op.requestStatus,
        logisticStatus: logistic,
        amount:         op.amount,
        feePayer:       op.feePayer,
        deliveryPrice:  op.deliveryPrice,
        returnPrice:    op.returnPrice,
        errorMessage:   op.errorMessage,
        createdAt:      op.createdAt.toISOString(),
        completedAt:    op.completedAt?.toISOString() ?? null,
        uncertain,
        manualStep:        op.manualStep,
        manualConfirmedAt: op.manualConfirmedAt?.toISOString() ?? null,
        canConfirm:        canAct && op.requestStatus === 'CREATED' && !!op.manualStep && !op.manualConfirmedAt,
        uncertainNote:     uncertain && opAdapter.noOperationLookup
          ? opAdapter.uncertainMessage?.(op.externalReference) ?? null
          : null,
        canRetryValidation: canAct && op.requestStatus === 'CREATED' && !!op.errorMessage
          && !!opAdapter.validateParcel
          && op.parcels.some((p) => opAdapter.parcelAwaitingValidation?.(p.rawStateName) === true),
        parcels:        op.parcels.map((p) => {
          const phase = parcelPhase(op.provider, p.rawStateName, p.role)
          return {
            role:           p.role,
            roleLabel:      ROLE_LABELS[op.type][p.role],
            trackingNumber: p.trackingNumber,
            stateLabel:     opAdapter.parcelStateLabel?.(p.rawStateName)
              ?? (phase === 'UNKNOWN' ? (p.rawStateName ?? '') : PARCEL_PHASE_LABELS[phase]),
            rawStateName:   p.rawStateName,
            unknownState:   phase === 'UNKNOWN',
            isReturn:       p.isReturn,
            lastEventAt:    p.lastEventAt?.toISOString() ?? null,
            events:         p.events.map((e) => {
              const ph = parcelPhase(op.provider, e.stateName, p.role)
              return {
                label:      e.stateName
                  ? (ph === 'UNKNOWN' ? e.stateName : `${PARCEL_PHASE_LABELS[ph]} (${e.stateName})`)
                  : e.eventType === 'parcel.isReturn.updated' ? (e.isReturn ? 'Passé en retour' : 'Retour annulé') : e.eventType,
                eventType:  e.eventType,
                isReturn:   e.isReturn,
                occurredAt: e.occurredAt.toISOString(),
              }
            }),
          }
        }),
      }
    })

  const status  = claimLogistics(claim.deliveryOperations)
  const adapter = provider ? DELIVERY_ADAPTERS[provider] : null
  return {
    visible: actions.length > 0 || operations.length > 0,
    canAct,
    actions,
    catalogSearch: !!adapter?.searchCatalog,
    providerName:  provider ? await carrierLabel(claim.vendorId, provider) : null,
    manualActions: actions.filter((t) => !!adapter?.manualSteps?.[t]),
    stopdeskOnly:  !!adapter?.stopdeskOnly,
    status,
    operations,
  }
}
