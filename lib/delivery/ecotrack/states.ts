// lib/delivery/ecotrack/states.ts — Flowmerce
//
// Traduction des états Ecotrack vers les étapes communes (ParcelPhase).
// Source : docs/livraison/ecotrack-api.md §6. Trois familles de valeurs :
//   A. `status` de get/orders et get/orders/status (prete_a_expedier… annule) ;
//   B. libellés de `status` de get/trackings/info ('Prêt à expédier'…) ;
//   C. `activity` de l'historique (get/tracking/info, get/trackings/info) :
//      c'est elle que Flowmerce enregistre pour le suivi.
// Comparaison sans accents ni casse (« payé_et_archivé » vu dans un exemple de
// la doc = `paye_et_archive` ; `Return_received` = `return_received`).
// Valeur inconnue : UNKNOWN, comptée « en cours » (ne casse rien).
//
// Sens d'un colis (`role`) : un enlèvement (PICKUP, colis RETURN chez
// Flowmerce) part de chez le client vers le marchand ; « livré » veut alors
// dire « arrivé chez le marchand » (BACK_TO_VENDOR). SENS DE PICKUP À
// CONFIRMER avec Ecotrack (la doc ne définit pas ce type).

import type { DeliveryParcelRole } from '@prisma/client'
import type { ParcelPhase } from '@/lib/delivery/types'

interface StateInfo {
  phase:    ParcelPhase
  /** Colis en retour vers l'expéditeur (livraison échouée). */
  isReturn: boolean
}

const S = (phase: ParcelPhase, isReturn = false): StateInfo => ({ phase, isReturn })

/** A. Valeurs de `status` (get/orders, get/orders/status). */
export const ECOTRACK_STATUSES: Readonly<Record<string, StateInfo>> = {
  prete_a_expedier:        S('CREATED'),
  en_ramassage:            S('IN_TRANSIT'),
  en_preparation_stock:    S('IN_TRANSIT'),
  vers_hub:                S('IN_TRANSIT'),
  en_hub:                  S('IN_TRANSIT'),
  vers_wilaya:             S('IN_TRANSIT'),
  en_preparation:          S('IN_TRANSIT'),
  en_livraison:            S('IN_TRANSIT'),
  suspendu:                S('IN_TRANSIT'),
  livre_non_encaisse:      S('DELIVERED'),
  encaisse_non_paye:       S('DELIVERED'),
  paiements_prets:         S('DELIVERED'),
  paye_et_archive:         S('DELIVERED'),
  retour_chez_livreur:     S('IN_TRANSIT', true),
  retour_transit_entrepot: S('IN_TRANSIT', true),
  retour_en_traitement:    S('IN_TRANSIT', true),
  retour_recu:             S('BACK_TO_VENDOR', true),
  retour_archive:          S('BACK_TO_VENDOR', true),
  annule:                  S('FAILED'),
}

/** B. Libellés de `status` (get/trackings/info), clés normalisées. */
export const ECOTRACK_STATUS_LABELS: Readonly<Record<string, StateInfo>> = {
  'pret a expedier':                S('CREATED'),
  'pret a preparer':                S('CREATED'),
  'en ramassage':                   S('IN_TRANSIT'),
  'stock en preparation':           S('IN_TRANSIT'),
  'vers hub':                       S('IN_TRANSIT'),
  'en hub':                         S('IN_TRANSIT'),
  'vers wilaya':                    S('IN_TRANSIT'),
  'en preparation':                 S('IN_TRANSIT'),
  'en livraison':                   S('IN_TRANSIT'),
  'suspendus':                      S('IN_TRANSIT'),
  'retours chez livreur':           S('IN_TRANSIT', true),
  'retours en traitement':          S('IN_TRANSIT', true),
  'retours prets':                  S('IN_TRANSIT', true),
  'retours a dispatcher vers stock': S('IN_TRANSIT', true),
  'retours en transit stock':       S('IN_TRANSIT', true),
  'retours recu':                   S('BACK_TO_VENDOR', true),
  'retours en stock':               S('BACK_TO_VENDOR', true),
  'retours archive':                S('BACK_TO_VENDOR', true),
  'livre non encaisse':             S('DELIVERED'),
  'livre encaisse non paye':        S('DELIVERED'),
  'paiement pret':                  S('DELIVERED'),
  'paiement archive':               S('DELIVERED'),
}

/** C. Valeurs d'`activity` (historique), clés normalisées. */
export const ECOTRACK_ACTIVITIES: Readonly<Record<string, StateInfo>> = {
  order_information_received_by_carrier: S('CREATED'),
  picked:                                S('IN_TRANSIT'),
  accepted_by_carrier:                   S('IN_TRANSIT'),
  dispatched_to_driver:                  S('IN_TRANSIT'),
  attempt_delivery:                      S('IN_TRANSIT'),
  return_asked:                          S('IN_TRANSIT', true),
  return_in_transit:                     S('IN_TRANSIT', true),
  return_received:                       S('BACK_TO_VENDOR', true),
  livred:                                S('DELIVERED'),
  encaissed:                             S('DELIVERED'),
  payed:                                 S('DELIVERED'),
  // `notification_on_order` : vu dans un exemple, non défini → inconnu (« en cours »).
}

/**
 * Statuts terminaux SUPPOSÉS — NON CONFIRMÉ par la doc (« Statuts terminaux :
 * Non documenté », seul indice : les commandes archivées sont exclues de
 * get/orders).
 */
export const ECOTRACK_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'paye_et_archive', 'retour_recu', 'retour_archive', 'annule',
])

/** Statuts qui prouvent la livraison au client (vérification d'une réclamation). */
export const ECOTRACK_DELIVERED_STATUSES: ReadonlySet<string> = new Set([
  'livre_non_encaisse', 'encaisse_non_paye', 'paiements_prets', 'paye_et_archive',
])

/** Activité de livraison : sa date est la date de livraison (délai de la politique). */
export const ECOTRACK_DELIVERED_ACTIVITY = 'livred'

/** Colis créé, pas encore validé par le marchand (aucune expédition). */
export const ECOTRACK_PENDING_VALIDATION_STATUS = 'prete_a_expedier'

/** Minuscules, sans accents, espaces réduits. */
export function normalizeEcotrackState(raw: string | null | undefined): string {
  return (raw ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** État connu, quelle que soit sa famille (A, B ou C) ; undefined sinon. */
function stateInfo(raw: string | null | undefined): StateInfo | undefined {
  const k = normalizeEcotrackState(raw)
  if (!k) return undefined
  return ECOTRACK_STATUSES[k] ?? ECOTRACK_ACTIVITIES[k] ?? ECOTRACK_STATUS_LABELS[k]
}

/** Étape d'un colis. `null` : aucun état ; inconnu : UNKNOWN (« en cours »). */
export function ecotrackStatusPhase(raw: string | null, role?: DeliveryParcelRole): ParcelPhase {
  if (raw === null || raw.trim() === '') return 'CREATED'
  const info = stateInfo(raw)
  if (!info) return 'UNKNOWN'
  // Enlèvement (sens à confirmer) : livré = arrivé chez le marchand.
  if (role === 'RETURN' && info.phase === 'DELIVERED') return 'BACK_TO_VENDOR'
  return info.phase
}

/** Colis en retour vers l'expéditeur (statut `retour_*`, activités de retour). */
export function isEcotrackReturnStatus(raw: string | null | undefined): boolean {
  return stateInfo(raw)?.isReturn === true
}

/** Statut de livraison effective (A) ou activité `livred` / postérieure (C). */
export function isEcotrackDeliveredStatus(raw: string | null | undefined): boolean {
  const k = normalizeEcotrackState(raw)
  return ECOTRACK_DELIVERED_STATUSES.has(k) || ECOTRACK_ACTIVITIES[k]?.phase === 'DELIVERED'
}

/** Statut terminal supposé (non confirmé). */
export function isEcotrackTerminalStatus(raw: string | null | undefined): boolean {
  return ECOTRACK_TERMINAL_STATUSES.has(normalizeEcotrackState(raw))
}
