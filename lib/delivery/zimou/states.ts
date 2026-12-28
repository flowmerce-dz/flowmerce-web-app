// lib/delivery/zimou/states.ts — Flowmerce
//
// SEUL endroit où les statuts Zimou Express sont traduits en étapes
// Flowmerce. Source : liste complète du dashboard (filtre `status_id[]`),
// docs/livraison/zimou-api.md §5, recopiée telle quelle.
//
// Traduction PAR IDENTIFIANT (`status_id`) : l'identifiant donne le statut
// (nom canonique ci-dessous), puis son étape. Le nom canonique est ce qui est
// enregistré (`rawStatus`), puis relu par `zimouStatusPhase`.
//
// Exception, l'ID 9 : contradictoire entre la doc (`/v3/helpers/package-statuses`
// : « RETOURNÉ ») et le dashboard (« ÉCHEC DE LIVRAISON »). Il est traité
// d'après le NOM renvoyé par l'API (`status_name`), jamais d'après l'ID.
//
// Statut inconnu (ID absent de la table, ou ID 9 au nom inattendu) : pas une
// erreur. Nom brut de l'API conservé, étape « UNKNOWN », comptée « en cours ».
//
// La doc ne donne PAS le sens des statuts : les étapes en sont déduites.
// Statuts terminaux NON confirmés par Zimou : `LIVRÉ` et
// `RETOURNEE AU VENDEUR (SAC)` (issues finales de /v3/packages-stats), et les
// statuts `… ANNULÉE` (terminaux par leur nom seulement). Tous les autres
// restent « en cours » et continuent d'être suivis.
//
// Retour d'un colis refusé (doc §4e) : REFUSÉ → RETOUR VERS CENTRE →
// RETOURNEE AU CENTRE → RETOUR VERS VENDEUR (SAC) → RETOURNEE AU VENDEUR (SAC),
// plus RETOUR A RETIRER et Retour (Station).
//
// Importable côté client comme côté serveur (aucune dépendance serveur).

import type { ParcelPhase } from '@/lib/delivery/types'

interface ZimouStatusDef {
  /** Nom exact de la liste officielle. */
  name:     string
  phase:    Exclude<ParcelPhase, 'UNKNOWN'>
  /** Colis qui ne sera pas (ou plus) remis au client : refus, retour en cours ou terminé. */
  isReturn: boolean
}

const s = (name: string, phase: ZimouStatusDef['phase'], isReturn = false): ZimouStatusDef => ({ name, phase, isReturn })

/** ID du statut « livré ». */
export const ZIMOU_DELIVERED_STATUS_ID = 8
/** ID contradictoire (doc / dashboard) : traité d'après son nom. */
export const ZIMOU_AMBIGUOUS_STATUS_ID = 9

/** Table officielle par ID (§5), sans l'ID 9. */
export const ZIMOU_STATUSES: Readonly<Record<number, ZimouStatusDef>> = {
  1:   s('EN PREPARATION', 'CREATED'),
  2:   s('PRÊT À EXPÉDIER', 'CREATED'),
  3:   s('EXPEDIE', 'IN_TRANSIT'),
  4:   s('VERS WILAYA ( SAC )', 'IN_TRANSIT'),
  5:   s('CENTRE ( HUB )', 'IN_TRANSIT'),
  6:   s('TRANSFERT (SAC)', 'IN_TRANSIT'),
  7:   s('SORTIE EN LIVRAISON', 'IN_TRANSIT'),
  8:   s('LIVRÉ', 'DELIVERED'),
  10:  s('ALERT', 'IN_TRANSIT'),
  11:  s('REPORTER (Date)', 'IN_TRANSIT'),
  12:  s('EN ATTENTE', 'IN_TRANSIT'),
  13:  s('TENTATIVE ÉCHOUÉE 1', 'IN_TRANSIT'),
  14:  s('TENTATIVE ÉCHOUÉE 2', 'IN_TRANSIT'),
  15:  s('TENTATIVE ÉCHOUÉE 3', 'IN_TRANSIT'),
  16:  s('RETOUR VERS CENTRE', 'IN_TRANSIT', true),
  17:  s('RETOURNEE AU CENTRE', 'IN_TRANSIT', true),
  18:  s('RETOUR A RETIRER', 'AWAITING_AT_OFFICE', true),
  19:  s('RETOUR VERS VENDEUR (SAC)', 'IN_TRANSIT', true),
  // Terminal supposé (non confirmé) : issue finale de /v3/packages-stats.
  20:  s('RETOURNEE AU VENDEUR (SAC)', 'BACK_TO_VENDOR', true),
  21:  s('SOCIETE PARTENAIRE', 'IN_TRANSIT'),
  // Premier statut du retour d'un colis refusé (doc §4e).
  22:  s('REFUSÉ', 'IN_TRANSIT', true),
  // Ramassage du colis chez le vendeur par un collecteur (pas chez le client).
  23:  s('PICKUP', 'IN_TRANSIT'),
  24:  s('En Dispatche', 'IN_TRANSIT'),
  25:  s('Dispatché', 'IN_TRANSIT'),
  26:  s('WAREHOUSE EN PREPARATION', 'CREATED'),
  27:  s('WAREHOUSE HORS STOCK', 'CREATED'),
  28:  s('WAREHOUSE PRET', 'CREATED'),
  29:  s('WAREHOUSE RETOURNÉE', 'IN_TRANSIT', true),
  30:  s('WAREHOUSE DEMANDE ANNULATION', 'IN_TRANSIT'),
  // Statuts « … ANNULÉE » : terminaux par leur nom (non confirmé par la doc).
  31:  s('WAREHOUSE ANNULÉE', 'FAILED'),
  32:  s('WAREHOUSE RETOURNÉE ENDOMAGÉ', 'IN_TRANSIT', true),
  33:  s('PAS ENCORE RAMASSÉ', 'CREATED'),
  34:  s('DROPSHIP EN PREPARATION', 'CREATED'),
  35:  s('DROPSHIP PRET', 'CREATED'),
  36:  s('ECHANGE A RETIRER', 'IN_TRANSIT'),
  37:  s('DROPSHIPS RETOURNEÉ', 'IN_TRANSIT', true),
  38:  s('DROPSHIPS RETOURNEÉ ENDOMMAGÉ', 'IN_TRANSIT', true),
  39:  s('ECHANGE COLLECTÉ', 'IN_TRANSIT'),
  40:  s('AU CENTRE', 'IN_TRANSIT'),
  41:  s('DROPSHIPS DEMANDE ANNULATION', 'IN_TRANSIT'),
  42:  s('DROPSHIPS ANNULÉE', 'FAILED'),
  43:  s('FRET EN PREPARATION', 'CREATED'),
  44:  s('FRET PRET', 'CREATED'),
  45:  s('FRET DEMANDE ANNULATION', 'IN_TRANSIT'),
  46:  s('FRET ANNULÉE', 'FAILED'),
  83:  s('Bloqué', 'IN_TRANSIT'),
  112: s('En localisation', 'IN_TRANSIT'),
  113: s('Prêt pour livreur', 'IN_TRANSIT'),
  114: s('En Transit', 'IN_TRANSIT'),
  115: s('En Hub', 'IN_TRANSIT'),
  116: s('Retour (Station)', 'IN_TRANSIT', true),
  // Remboursement et paiement : sens non documenté, comptés « en cours ».
  119: s('Remboursé', 'IN_TRANSIT'),
  120: s('Paiement En Cours', 'IN_TRANSIT'),
  121: s('En Remboursement', 'IN_TRANSIT'),
}

/**
 * ID 9, d'après le nom renvoyé par l'API. « ÉCHEC DE LIVRAISON » (dashboard)
 * : livraison ratée, pas encore un retour (le retour commence par REFUSÉ,
 * doc §4e) ; « RETOURNÉ » (doc) : colis retourné, retour pas confirmé
 * terminal. Tout autre nom : inconnu.
 */
const STATUS_9_BY_NAME: readonly ZimouStatusDef[] = [
  s('ÉCHEC DE LIVRAISON', 'IN_TRANSIT'),
  s('RETOURNÉ', 'IN_TRANSIT', true),
]

/** Clé de comparaison : sans accents, casse, ni espaces superflus (« ( SAC ) » = « (SAC) »). */
const key = (name: string) => name
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .toLowerCase()
  .replace(/\s+/g, ' ')
  .replace(/\(\s+/g, '(')
  .replace(/\s+\)/g, ')')
  .trim()

const BY_NAME = new Map<string, ZimouStatusDef>(
  [...Object.values(ZIMOU_STATUSES), ...STATUS_9_BY_NAME].map((d) => [key(d.name), d]),
)

const TERMINAL_PHASES: ReadonlySet<ParcelPhase> = new Set(['DELIVERED', 'BACK_TO_VENDOR', 'FAILED'])

export interface ZimouResolvedStatus {
  /** Nom enregistré : canonique (par ID), ou nom brut de l'API (ID 9, ID inconnu). null : aucun. */
  rawStatus: string | null
  /** null : statut inconnu, on ne sait pas. */
  isReturn:  boolean | null
}

/**
 * Statut d'un colis tel que l'API le renvoie (`status_id` + `status_name`).
 * L'ID fait foi, sauf l'ID 9 (nom) et un ID inconnu (nom brut gardé).
 */
export function resolveZimouStatus(id: number | null, name: string | null): ZimouResolvedStatus {
  if (id !== null && id !== ZIMOU_AMBIGUOUS_STATUS_ID) {
    const def = ZIMOU_STATUSES[id]
    if (def) return { rawStatus: def.name, isReturn: def.isReturn }
  }
  const raw = name?.trim() || null
  if (!raw) return { rawStatus: null, isReturn: null }
  const def = BY_NAME.get(key(raw))
  return def ? { rawStatus: def.name, isReturn: def.isReturn } : { rawStatus: raw, isReturn: null }
}

/**
 * Étape d'un statut enregistré (nom canonique ou nom brut). `null` (aucun
 * statut lu) : CREATED, l'opération vient d'être créée. Inconnu : UNKNOWN
 * (compté « en cours »).
 */
export function zimouStatusPhase(raw: string | null | undefined): ParcelPhase {
  if (!raw?.trim()) return 'CREATED'
  return BY_NAME.get(key(raw))?.phase ?? 'UNKNOWN'
}

/** Colis refusé ou en retour (statut enregistré). */
export function isZimouReturnStatus(raw: string | null | undefined): boolean {
  return !!raw && BY_NAME.get(key(raw))?.isReturn === true
}

/** Statuts de paiement ou de remboursement, qui suivent une livraison (119, 120, 121). */
export const ZIMOU_POST_DELIVERY_STATUS_IDS: readonly number[] = [119, 120, 121]

const POST_DELIVERY = new Set(ZIMOU_POST_DELIVERY_STATUS_IDS.map((id) => key(ZIMOU_STATUSES[id].name)))

/**
 * Statut de paiement ou de remboursement (statut enregistré) : le colis a pu
 * être livré avant, ce que seul l'historique dit.
 */
export function isZimouPostDeliveryStatus(raw: string | null | undefined): boolean {
  return !!raw && POST_DELIVERY.has(key(raw))
}

/** Statut terminal SUPPOSÉ (non confirmé par Zimou) : plus aucun changement attendu. */
export function isZimouTerminalStatus(raw: string | null | undefined): boolean {
  return !!raw && TERMINAL_PHASES.has(zimouStatusPhase(raw))
}
