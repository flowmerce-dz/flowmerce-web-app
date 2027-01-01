// lib/delivery/ecom-delivery/states.ts — Flowmerce
//
// Libellés E-com Delivery vers les étapes communes (ParcelPhase).
//
// E-com Delivery décrit un colis par DEUX champs : la situation (avancement
// commercial, 28 valeurs documentées) et l'état logistique (état physique).
// Le parcours d'un colis mélange les deux dans un seul libellé (« En
// Préparation », « Au Bureau », « Ne Réponde pas #1 », « Livrée »…) : une
// seule table, par libellé normalisé, sert donc partout.
//
// Trois familles :
//   · ÉTATS : le libellé devient l'état courant du colis ;
//   · CONSERVÉS SANS CHANGER L'ÉTAT : simples contacts (appel, SMS, WhatsApp),
//     libellés sans information (« EnCours », état par défaut) ou dont le sens
//     n'est pas documenté (« Récupérer ») ;
//   · INCONNUS : traités comme les conservés, jamais une erreur.
//
// « BIZ » : colis généré par E-com Delivery pour le retour d'un échange
// livré. Il annonce le retour de l'ancien produit, sans dire qu'il est arrivé
// chez le marchand : c'est l'étape manuelle « Produit reçu »
// (adapter.parcelManualSteps).
//
// « Retour de Dispatche » et « Retour Navette » : mouvements internes, rien ne
// dit que le colis revient définitivement au marchand : « en cours », jamais
// un échec. L'échec est « Annuler », « Annuler x3 » (3 tentatives) ou
// « Commande Annuler ».

import type { ParcelPhase } from '@/lib/delivery/types'

interface StateInfo {
  phase:    ParcelPhase
  /** Livraison échouée : le colis repart vers le marchand. */
  isReturn: boolean
}

const S = (phase: ParcelPhase, isReturn = false): StateInfo => ({ phase, isReturn })

/** Créé, pas encore confirmé (`confirmee: 0`) : encore modifiable et supprimable. */
export const ECOM_PENDING_STATE = 'En Préparation'
/** Confirmé (`confirmee: 1`, bouton « Prêt à expédier ») : pris en charge. */
export const ECOM_CONFIRMED_STATE = 'En Traitement'

/** Libellé normalisé : sans accents, minuscules, ponctuation en espaces. */
export function normalizeEcomLabel(raw: string | null | undefined): string {
  return (raw ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Libellés (normalisés) qui deviennent l'état courant du colis. */
export const ECOM_STATES: Readonly<Record<string, StateInfo>> = {
  // Avant l'expédition.
  'en preparation':            S('CREATED'),
  'en traitement':             S('CREATED'),
  'attend confirmation':       S('CREATED'),
  'commande confirmee':        S('CREATED'),
  'commande reporte':          S('CREATED'),
  'commande a relance':        S('CREATED'),
  // Acheminement et tentatives de livraison.
  'au bureau':                 S('IN_TRANSIT'),
  'dispatcher':                S('IN_TRANSIT'),
  'sortir en livraison':       S('IN_TRANSIT'),
  'en livraison':              S('IN_TRANSIT'),
  'ne reponde pas 1':          S('IN_TRANSIT'),
  'ne reponde pas 2':          S('IN_TRANSIT'),
  'ne reponde pas 3':          S('IN_TRANSIT'),
  'en attente du client':      S('IN_TRANSIT'),
  'reporte':                   S('IN_TRANSIT'),
  'reporte commune erronee':   S('IN_TRANSIT'),
  'reporte wilaya erronee':    S('IN_TRANSIT'),
  'retour de dispatche':       S('IN_TRANSIT'),
  'retour navette':            S('IN_TRANSIT'),
  // Livré, puis argent encaissé et reversé : le colis reste livré.
  'livree':                    S('DELIVERED'),
  'encaisser':                 S('DELIVERED'),
  'recouvert':                 S('DELIVERED'),
  // Fins sans livraison.
  'annuler':                   S('FAILED', true),
  'annuler x3':                S('FAILED', true),
  'commande annuler':          S('FAILED'),
  'supprimee':                 S('FAILED'),
}

/** « Livrée » : date de remise au client. */
export const ECOM_DELIVERED_LABEL = 'livree'
/** Colis de retour d'un échange livré, généré par E-com Delivery. */
const EXCHANGE_RETURN_LABEL = 'biz'
const DELETED_LABEL = 'supprimee'

/** Colis de retour d'un échange (« BIZ ») : jamais un colis d'origine ni le nôtre. */
export const isEcomExchangeReturn = (label: string | null | undefined): boolean =>
  normalizeEcomLabel(label) === EXCHANGE_RETURN_LABEL

/** Colis supprimé avant l'expédition, encore renvoyé par l'API. */
export const isEcomDeleted = (label: string | null | undefined): boolean =>
  normalizeEcomLabel(label) === DELETED_LABEL

/** Libellé qui change l'état du colis ; undefined : conservé sans changer l'état (ou inconnu). */
export function ecomState(raw: string | null | undefined): StateInfo | undefined {
  const k = normalizeEcomLabel(raw)
  return k && Object.prototype.hasOwnProperty.call(ECOM_STATES, k) ? ECOM_STATES[k] : undefined
}

/** Étape d'un colis. `null` : aucun état ; inconnu : UNKNOWN (« en cours »). */
export function ecomStatePhase(raw: string | null): ParcelPhase {
  if (raw === null || raw.trim() === '') return 'CREATED'
  // État par défaut, sans information : colis créé.
  if (normalizeEcomLabel(raw) === 'encours') return 'CREATED'
  return ecomState(raw)?.phase ?? 'UNKNOWN'
}

/**
 * État courant d'après les deux champs : la situation si elle dit quelque
 * chose, sinon l'état logistique (ex. situation « EnCours », état « Au Bureau »).
 * « Supprimée » l'emporte toujours.
 * null : aucun des deux n'est un état connu.
 */
export function ecomCurrentState(p: { situation: string | null; logistic: string | null }): string | null {
  const labels = [p.situation, p.logistic]
  return labels.find(isEcomDeleted) ?? labels.find((l) => ecomState(l) !== undefined) ?? null
}
