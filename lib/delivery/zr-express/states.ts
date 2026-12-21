// lib/delivery/zr-express/states.ts — Flowmerce
//
// SEUL endroit où les états ZR Express (workflow unique) sont traduits en
// étapes Flowmerce. Un état absent de cette table n'est pas une erreur : le
// colis passe en étape « UNKNOWN », son nom brut est conservé et affiché tel
// quel, et le statut logistique le traite comme « en cours ».
//
// Importable côté client comme côté serveur (aucune dépendance serveur).

import { PARCEL_PHASE_LABELS, type ParcelPhase } from '@/lib/delivery/types'

export type { ParcelPhase }

const ZR_STATE_PHASES: Record<string, Exclude<ParcelPhase, 'UNKNOWN'>> = {
  // Opération créée
  commande_recue:                   'CREATED',
  en_traitement:                    'CREATED',
  appel_confirmation:               'CREATED',
  commande_confirmee:               'CREATED',
  en_preparation:                   'CREATED',
  pret_a_expedier:                  'CREATED',
  en_attente_dechange:              'CREATED',
  // En cours
  confirme_au_bureau:               'IN_TRANSIT',
  confirme_chez_partenaire:         'IN_TRANSIT',
  dispatch:                         'IN_TRANSIT',
  vers_wilaya:                      'IN_TRANSIT',
  en_livraison:                     'IN_TRANSIT',
  sortie_en_livraison:              'IN_TRANSIT',
  retour_sous_traitant:             'IN_TRANSIT',
  // Livré au client
  livre:                            'DELIVERED',
  encaisse:                         'DELIVERED',
  recouvert:                        'DELIVERED',
  // Récupéré chez le client
  colis_recupere:                   'PICKED_UP',
  // En attente au bureau
  attente_recuperation_fournisseur: 'AWAITING_AT_OFFICE',
  // Revenu chez le marchand
  recupere_par_fournisseur:         'BACK_TO_VENDOR',
  reinjecte_dans_stock:             'BACK_TO_VENDOR',
  remboursement_reinjecte:          'BACK_TO_VENDOR',
}

/**
 * Étape d'un état ZR. `null` (aucun événement reçu) : CREATED, l'opération
 * vient d'être créée. Nom inconnu : UNKNOWN. Casse et espaces ignorés.
 */
export function zrStatePhase(rawStateName: string | null | undefined): ParcelPhase {
  const key = rawStateName?.trim().toLowerCase()
  if (!key) return 'CREATED'
  return Object.prototype.hasOwnProperty.call(ZR_STATE_PHASES, key) ? ZR_STATE_PHASES[key] : 'UNKNOWN'
}

/** Libellé affiché d'un état : l'étape connue, sinon le nom brut tel quel. */
export function zrStateLabel(rawStateName: string | null | undefined): string {
  const phase = zrStatePhase(rawStateName)
  return phase === 'UNKNOWN' ? String(rawStateName).trim() : PARCEL_PHASE_LABELS[phase]
}
