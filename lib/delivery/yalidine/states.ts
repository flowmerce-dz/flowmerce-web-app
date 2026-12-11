// lib/delivery/yalidine/states.ts — Flowmerce
//
// SEUL endroit où les statuts Yalidine (`last_status`, `status` de
// /histories) sont traduits en étapes Flowmerce. Valeurs exactes de l'API,
// accents compris (« Echèc livraison », « A vérifier »…) ; la casse, les
// espaces aux bords et la forme Unicode (NFC/NFD) sont ignorés.
//
// Un statut absent de cette table n'est pas une erreur : étape « UNKNOWN »,
// nom brut affiché tel quel, et le statut logistique le traite comme « en
// cours ».
//
// Sources : 30 statuts concordants dans trois implémentations open source,
// 6 dans deux autres (« En passation », « En transit », « Annulé »,
// « Alerte résolue », « Retour non retiré », « Colis abandonné »), et
// « Switch annulé ». Yalidine ne publie pas de liste officielle.
//
// Importable côté client comme côté serveur (aucune dépendance serveur).

import { PARCEL_PHASE_LABELS, type ParcelPhase } from '@/lib/delivery/types'

const YALIDINE_STATUS_PHASES: Readonly<Record<string, Exclude<ParcelPhase, 'UNKNOWN'>>> = {
  // Pas encore pris en charge par le livreur
  'Pas encore expédié':   'CREATED',
  'A vérifier':           'CREATED',
  'En préparation':       'CREATED',
  'Pas encore ramassé':   'CREATED',
  'Prêt à expédier':      'CREATED',
  // En cours d'acheminement vers le client
  'Ramassé':              'IN_TRANSIT',
  'Bloqué':               'IN_TRANSIT',
  'Débloqué':             'IN_TRANSIT',
  'Transfert':            'IN_TRANSIT',
  'Expédié':              'IN_TRANSIT',
  'Centre':               'IN_TRANSIT',
  'En localisation':      'IN_TRANSIT',
  'Vers Wilaya':          'IN_TRANSIT',
  'Reçu à Wilaya':        'IN_TRANSIT',
  'Prêt pour livreur':    'IN_TRANSIT',
  'Sorti en livraison':   'IN_TRANSIT',
  'En attente':           'IN_TRANSIT',
  'En alerte':            'IN_TRANSIT',
  'Alerte résolue':       'IN_TRANSIT',
  'Tentative échouée':    'IN_TRANSIT',
  'En passation':         'IN_TRANSIT',
  'En transit':           'IN_TRANSIT',
  // Au bureau, en attente de retrait (client, ou marchand pour un retour)
  'En attente du client': 'AWAITING_AT_OFFICE',
  'Retour à retirer':     'AWAITING_AT_OFFICE',
  'Retour non retiré':    'AWAITING_AT_OFFICE',
  // Livré au client
  'Livré':                'DELIVERED',
  // Livraison échouée, colis en retour vers le marchand
  'Echèc livraison':      'IN_TRANSIT',
  'Retour vers centre':   'IN_TRANSIT',
  'Retourné au centre':   'IN_TRANSIT',
  'Retour transfert':     'IN_TRANSIT',
  'Retour groupé':        'IN_TRANSIT',
  'Retour vers vendeur':  'IN_TRANSIT',
  // Revenu chez le marchand
  'Retourné au vendeur':  'BACK_TO_VENDOR',
  // Fin sans livraison
  'Annulé':               'FAILED',
  'Colis abandonné':      'FAILED',
  'Echange échoué':       'FAILED',
  'Switch annulé':        'FAILED',
}

/** Statuts connus, valeurs exactes de l'API. */
export const YALIDINE_STATUSES: readonly string[] = Object.keys(YALIDINE_STATUS_PHASES)

/**
 * Statuts terminaux : plus aucun changement attendu, le suivi par
 * interrogation peut s'arrêter. Non confirmé par Yalidine : déduit du sens
 * des statuts.
 */
export const YALIDINE_TERMINAL_STATUSES: readonly string[] = [
  'Livré',
  'Retourné au vendeur',
  'Annulé',
  'Colis abandonné',
  'Echange échoué',
  'Switch annulé',
]

/**
 * Statuts d'un colis qui ne sera pas (ou plus) remis au client : livraison
 * échouée, retour en cours ou terminé.
 */
export const YALIDINE_RETURN_STATUSES: readonly string[] = [
  'Echèc livraison',
  'Retour vers centre',
  'Retourné au centre',
  'Retour transfert',
  'Retour groupé',
  'Retour à retirer',
  'Retour vers vendeur',
  'Retourné au vendeur',
  'Retour non retiré',
]

const key = (s: string) => s.normalize('NFC').trim().toLowerCase()

const BY_KEY = new Map(Object.entries(YALIDINE_STATUS_PHASES).map(([s, phase]) => [key(s), phase]))
const TERMINAL = new Set(YALIDINE_TERMINAL_STATUSES.map(key))
const RETURNS  = new Set(YALIDINE_RETURN_STATUSES.map(key))

/**
 * Étape d'un statut Yalidine. `null` (aucun statut lu) : CREATED, l'opération
 * vient d'être créée. Statut inconnu : UNKNOWN (compté « en cours »).
 */
export function yalidineStatusPhase(raw: string | null | undefined): ParcelPhase {
  if (!raw?.trim()) return 'CREATED'
  return BY_KEY.get(key(raw)) ?? 'UNKNOWN'
}

/** Statut terminal (non confirmé par Yalidine). */
export function isYalidineTerminalStatus(raw: string | null | undefined): boolean {
  return !!raw && TERMINAL.has(key(raw))
}

/**
 * Colis réellement parti en retour, pour le suivi (`isReturn`). Une tentative
 * de livraison échouée (`Echèc livraison`) n'en est pas un : Yalidine retente
 * la livraison, l'opération reste « en cours ».
 */
export function isYalidineReturning(raw: string | null | undefined): boolean {
  return isYalidineReturnStatus(raw) && key(raw!) !== key('Echèc livraison')
}

/** Colis en échec de livraison ou en retour (vérification d'une réclamation). */
export function isYalidineReturnStatus(raw: string | null | undefined): boolean {
  return !!raw && RETURNS.has(key(raw))
}

/** Libellé affiché d'un statut : l'étape connue, sinon le nom brut tel quel. */
export function yalidineStatusLabel(raw: string | null | undefined): string {
  const phase = yalidineStatusPhase(raw)
  return phase === 'UNKNOWN' ? String(raw).trim() : PARCEL_PHASE_LABELS[phase]
}
