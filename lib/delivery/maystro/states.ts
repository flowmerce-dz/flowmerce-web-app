// lib/delivery/maystro/states.ts — Flowmerce
//
// Statuts Maystro Delivery (des nombres, docs/livraison/maystro-api.md §6) vers
// les étapes communes (ParcelPhase).
//
// Un statut est enregistré sous le NOM que le marchand lit dans son espace
// Maystro (« Expédiée », « Livrée »…). Ce nom sert d'identifiant en base : ne
// jamais en renommer un.
//
// Le statut 50 n'a pas le même sens partout :
//   · livraison, échange, renvoi : annulée, échec ;
//   · remboursement : le livreur A RÉCUPÉRÉ le produit, qui repart vers le
//     marchand (51 puis 52). C'est aussi le statut d'un remboursement annulé :
//     sans passage du livreur avant lui, on ne peut pas trancher.
// Le parcours d'un remboursement commence au statut 15, celui d'une livraison
// au statut 4 (ou 11) : c'est ce qui les distingue (`maystroStates`).
//
// « Non reçue » (53) : sens non précisé par la doc. Gardée dans l'historique
// sans changer l'étape, comme tout statut inconnu : jamais une erreur.

import type { DeliveryParcelRole } from '@prisma/client'
import type { ParcelPhase } from '@/lib/delivery/types'

export const MAYSTRO_STATUS = {
  READY_TO_SHIP: 15,
  DELIVERED:     41,
  ABORTED:       50,
} as const

const NAMES: Readonly<Record<number, string>> = {
  4:  'Créée',
  5:  'Ramassage demandé',
  6:  'En traitement',
  8:  'En attente de transit',
  9:  'En transit',
  10: 'En transit pour retour',
  11: 'En attente',
  12: 'Hors stock',
  15: 'Prête pour livraison',
  22: 'Attribuée',
  31: 'Expédiée',
  32: 'En alerte',
  33: 'Prête pour le ramassage',
  41: 'Livrée',
  42: 'Reportée',
  50: 'Annulée',
  51: 'Prête pour retour',
  52: 'Retournée',
  53: 'Non reçue',
}

/** Remboursement au statut 50, après le passage du livreur. */
export const MAYSTRO_COLLECTED = 'Produit récupéré'
/** Remboursement au statut 50, sans passage du livreur avant : récupéré ou annulé. */
export const MAYSTRO_COLLECTED_OR_CANCELLED = 'Annulée ou produit récupéré'

/** Nom d'un statut ; un statut inconnu garde son numéro. */
export const maystroStatusName = (status: number): string => NAMES[status] ?? `Statut ${status}`

const PHASES: Readonly<Record<string, ParcelPhase>> = {
  'Créée':                   'CREATED',
  'Ramassage demandé':       'CREATED',
  'En attente':              'CREATED',
  'Hors stock':              'CREATED',
  'En traitement':           'IN_TRANSIT',
  'En attente de transit':   'IN_TRANSIT',
  'En transit':              'IN_TRANSIT',
  'Prête pour livraison':    'IN_TRANSIT',
  'Attribuée':               'IN_TRANSIT',
  'Expédiée':                'IN_TRANSIT',
  'En alerte':               'IN_TRANSIT',
  'Reportée':                'IN_TRANSIT',
  'Prête pour le ramassage': 'AWAITING_AT_OFFICE',
  'Livrée':                  'DELIVERED',
  'Annulée':                 'FAILED',
  // Livraison échouée : le colis revient vers le marchand.
  'En transit pour retour':  'IN_TRANSIT',
  'Prête pour retour':       'IN_TRANSIT',
  'Retournée':               'BACK_TO_VENDOR',
  [MAYSTRO_COLLECTED]:       'PICKED_UP',
}

/** Colis retour (remboursement) : ce qui n'a pas le même sens qu'à l'aller. */
const RETURN_PHASES: Readonly<Record<string, ParcelPhase>> = {
  // Premier statut d'un remboursement : le livreur n'est pas encore passé.
  'Prête pour livraison': 'CREATED',
  // Récupéré ou annulé, et livraison sans client à livrer : rien de certain.
  'Annulée':              'UNKNOWN',
  'Livrée':               'UNKNOWN',
}

/** Colis vers le client : au statut 50, il n'a jamais été remis. */
const NEW_PHASES: Readonly<Record<string, ParcelPhase>> = {
  [MAYSTRO_COLLECTED]:              'FAILED',
  [MAYSTRO_COLLECTED_OR_CANCELLED]: 'FAILED',
}

const lookup = (table: Readonly<Record<string, ParcelPhase>>, raw: string): ParcelPhase | undefined =>
  Object.prototype.hasOwnProperty.call(table, raw) ? table[raw] : undefined

/** Étape d'un colis. `null` : aucun état ; inconnu : UNKNOWN (« en cours »). */
export function maystroStatePhase(raw: string | null, role?: DeliveryParcelRole): ParcelPhase {
  const v = raw?.trim()
  if (!v) return 'CREATED'
  const byRole = role === 'RETURN' ? lookup(RETURN_PHASES, v) : role === 'NEW' ? lookup(NEW_PHASES, v) : undefined
  return byRole ?? lookup(PHASES, v) ?? 'UNKNOWN'
}

// ── Parcours ─────────────────────────────────────────────────────────────────

/** Le livreur est sorti avec la commande. */
const OUT_WITH_DRIVER: ReadonlySet<number> = new Set([31, 32, 33, 42])
/** Annulation ou retour : après une livraison, ces statuts ne la défont pas. */
const AFTER_DELIVERY: ReadonlySet<number> = new Set([10, 50, 51, 52])
/** Colis en route vers le marchand, ou revenu. */
const GOING_BACK: ReadonlySet<number> = new Set([10, 51, 52])
/** Documenté, mais sans dire ce qui n'a pas été reçu, ni par qui. */
const UNCLEAR: ReadonlySet<number> = new Set([53])

export interface MaystroState {
  rawStatus: string
  isReturn:  boolean | null
  /** Gardé dans l'historique sans devenir l'état courant. */
  keepState: boolean
}

/** Parcours d'un remboursement : il commence au statut 15 (doc « Where an order starts »). */
export const isMaystroRefundPath = (statuses: readonly number[]): boolean =>
  statuses[0] === MAYSTRO_STATUS.READY_TO_SHIP

/**
 * États d'un parcours, du plus ancien au plus récent (même longueur).
 *
 * Après « Livrée », un statut d'annulation ou de retour est conservé sans
 * changer l'état : sur un échange, c'est l'ancien produit qui revient, le
 * nouveau reste livré.
 */
export function maystroStates(statuses: readonly number[]): MaystroState[] {
  const refund = isMaystroRefundPath(statuses)
  let delivered = false
  let out       = false
  return statuses.map((status) => {
    const known = status in NAMES && !UNCLEAR.has(status)
    const rawStatus = refund && status === MAYSTRO_STATUS.ABORTED
      ? (out ? MAYSTRO_COLLECTED : MAYSTRO_COLLECTED_OR_CANCELLED)
      : maystroStatusName(status)
    const state: MaystroState = {
      rawStatus,
      isReturn:  refund || !known ? null : GOING_BACK.has(status),
      keepState: !known || (!refund && delivered && AFTER_DELIVERY.has(status)),
    }
    if (status === MAYSTRO_STATUS.DELIVERED) delivered = true
    if (OUT_WITH_DRIVER.has(status)) out = true
    return state
  })
}

// ── Commande d'origine ───────────────────────────────────────────────────────

export type MaystroDelivery =
  | 'delivered'
  /** Livrée, puis annulation ou retour. */
  | 'returned_after_delivery'
  | 'returned'
  | 'not_delivered'
  /** Statut inconnu ou ambigu : rien n'est conclu. */
  | 'unknown'

/** Livraison d'après le statut courant et le parcours (du plus ancien au plus récent). */
export function maystroDelivery(current: number | null, statuses: readonly number[]): MaystroDelivery {
  const status = current ?? statuses.at(-1) ?? null
  const last   = statuses.lastIndexOf(MAYSTRO_STATUS.DELIVERED)
  const undone = last >= 0 && statuses.slice(last + 1).some((s) => AFTER_DELIVERY.has(s))
  if (status === MAYSTRO_STATUS.DELIVERED) return undone ? 'returned_after_delivery' : 'delivered'
  if (last >= 0) return 'returned_after_delivery'
  if (status === null || !(status in NAMES) || UNCLEAR.has(status)) return 'unknown'
  return AFTER_DELIVERY.has(status) ? 'returned' : 'not_delivered'
}
