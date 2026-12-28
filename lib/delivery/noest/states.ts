// lib/delivery/noest/states.ts — Flowmerce
//
// Événements NOEST (`activity[].event_key`, docs/livraison/noest-api.md §5.1)
// vers les étapes communes (ParcelPhase). NOEST ne donne aucun « statut
// actuel » : l'état d'un colis est le dernier événement daté qui en change
// l'étape. Le caractère terminal n'est documenté pour aucun événement.
//
// Trois familles :
//   · ÉTATS : l'événement devient l'état courant du colis ;
//   · CONSERVÉS SANS CHANGER L'ÉTAT : ambigus ou purement informatifs
//     (modification, surfacturation, annulation d'un retour ou d'un
//     versement, échange « validé » dont le sens n'est pas documenté) ;
//   · INCONNUS : traités comme les conservés, jamais une erreur.
//
// Sens d'un colis (`role`) : un pick-up (colis RETURN chez Flowmerce) part de
// chez le client. Seul `pickup_picked_recu` dit que le produit est arrivé
// chez le marchand (BACK_TO_VENDOR). Un « livré » ou un retour sur un pick-up
// n'est pas documenté : compté « en cours », jamais « revenu ».
//
// Échange (`type_id` 2, un seul colis) : `livre` = nouveau produit remis.
// Rien ne confirme que l'ancien produit est revenu : c'est l'étape manuelle
// « Produit reçu » du marchand (adapter.parcelManualSteps).

import type { DeliveryParcelRole } from '@prisma/client'
import type { ParcelPhase } from '@/lib/delivery/types'

interface EventInfo {
  phase:    ParcelPhase
  /** Colis en retour vers le marchand (livraison échouée). */
  isReturn: boolean
}

const E = (phase: ParcelPhase, isReturn = false): EventInfo => ({ phase, isReturn })

/** Événements qui deviennent l'état courant du colis. */
export const NOEST_STATE_EVENTS: Readonly<Record<string, EventInfo>> = {
  upload:                                E('CREATED'),
  customer_validation:                   E('CREATED'),
  validation_collect_colis:              E('IN_TRANSIT'),
  validation_reception_admin:            E('IN_TRANSIT'),
  validation_reception:                  E('IN_TRANSIT'),
  fdr_activated:                         E('IN_TRANSIT'),
  sent_to_redispatch:                    E('IN_TRANSIT'),
  nouvel_tentative_asked_by_customer:    E('IN_TRANSIT'),
  mise_a_jour:                           E('IN_TRANSIT'),
  colis_suspendu:                        E('IN_TRANSIT'),
  return_redispatched_to_livraison:      E('IN_TRANSIT'),
  return_asked_by_customer:              E('IN_TRANSIT', true),
  return_asked_by_hub:                   E('IN_TRANSIT', true),
  return_dispatched_to_warehouse:        E('IN_TRANSIT', true),
  retour_dispatched_to_partenaires:      E('IN_TRANSIT', true),
  return_dispatched_to_partenaire:       E('IN_TRANSIT', true),
  colis_retour_transmit_to_partner:      E('IN_TRANSIT', true),
  livraison_echoue_recu:                 E('BACK_TO_VENDOR', true),
  return_validated_by_partener:          E('BACK_TO_VENDOR', true),
  livre:                                 E('DELIVERED'),
  livred:                                E('DELIVERED'),
  // Versement au marchand : postérieur à la livraison, le colis reste livré.
  verssement_admin_cust:                 E('DELIVERED'),
  validation_reception_cash_by_partener: E('DELIVERED'),
  pickedup:                              E('PICKED_UP'),
  valid_return_pickup:                   E('PICKED_UP'),
  colis_pickup_transmit_to_partner:      E('PICKED_UP'),
  pickup_picked_recu:                    E('BACK_TO_VENDOR'),
}

/** Événements documentés conservés dans l'historique sans changer l'état. */
export const NOEST_KEEP_STATE_EVENTS: ReadonlySet<string> = new Set([
  'annulation_dispatch_retour',
  'cancel_return_dispatched_to_partenaire',
  'verssement_admin_cust_canceled',
  'verssement_hub_cust_canceled',
  'echange_valide',
  'echange_valid_by_hub',
  'ask_to_delete_by_admin',
  'ask_to_delete_by_hub',
  'edited_informations',
  'edit_price',
  'edit_wilaya',
  'extra_fee',
])

/** Livré au client (vérification d'une réclamation, date de livraison). */
export const NOEST_DELIVERED_EVENTS: ReadonlySet<string> = new Set(['livre', 'livred'])

/** Commande créée, pas encore validée (`valid/order`) : « Prêt à expédier » dans NOEST. */
export const NOEST_PENDING_VALIDATION_EVENT = 'upload'
/** Commande validée (`customer_validation`, « Validé ») : état enregistré après `valid/order`. */
export const NOEST_VALIDATED_EVENT = 'customer_validation'
/** Produit d'un pick-up arrivé chez le marchand. */
export const NOEST_PICKUP_RECEIVED_EVENT = 'pickup_picked_recu'

/** Minuscules, espaces retirés aux bords. */
export function normalizeNoestEvent(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase()
}

/** Événement qui change l'état du colis ; undefined : conservé sans changer l'état (ou inconnu). */
export function noestStateEvent(raw: string | null | undefined): EventInfo | undefined {
  const k = normalizeNoestEvent(raw)
  return k ? NOEST_STATE_EVENTS[k] : undefined
}

/** Colis en retour vers le marchand (livraison échouée). */
export function isNoestReturnEvent(raw: string | null | undefined): boolean {
  return noestStateEvent(raw)?.isReturn === true
}

/** Étape d'un colis. `null` : aucun événement ; inconnu ou ambigu : UNKNOWN (« en cours »). */
export function noestEventPhase(raw: string | null, role?: DeliveryParcelRole): ParcelPhase {
  if (raw === null || raw.trim() === '') return 'CREATED'
  const k = normalizeNoestEvent(raw)
  const info = NOEST_STATE_EVENTS[k]
  if (!info) return 'UNKNOWN'
  if (role === 'RETURN' && k !== NOEST_PICKUP_RECEIVED_EVENT
      && (info.phase === 'DELIVERED' || info.phase === 'BACK_TO_VENDOR')) {
    // Pick-up : seul `pickup_picked_recu` prouve l'arrivée chez le marchand.
    return 'IN_TRANSIT'
  }
  return info.phase
}
