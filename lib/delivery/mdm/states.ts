// lib/delivery/mdm/states.ts — Flowmerce
//
// Statuts MDM (`status`, `statusHistory[].status`) vers les étapes communes
// (ParcelPhase). Le même statut n'a pas le même sens selon le rôle du colis
// chez Flowmerce (`role`) :
//   · NEW    : colis vers le client (`deliveryId` d'un échange, renvoi après
//              réparation). `returned` = livraison échouée revenue ;
//   · RETURN : colis de récupération (`refundId`, `exchangeId`). `returned` =
//              produit revenu chez le marchand (NON CONFIRMÉ, voir plus bas).
//
// Statut inconnu : historisé sans changer l'étape (`keepState`), étape UNKNOWN
// (« en cours »), jamais une erreur.
//
// Colis archivé (`archived: true`) sans être arrivé au bout : annulé (vu sur
// un compte réel : le `REF-…` d'un remboursement annulé garde
// `refund-pending` et passe `archived: true`). Une entrée `archived`
// synthétique est ajoutée à l'historique (lib/delivery/mdm/shipments.ts) :
// étape FAILED, le colis ne reste jamais « en cours » indéfiniment.
//
// NON CONFIRMÉ (isolé ici) : statut final d'un produit revenu chez le
// marchand. `returned` est retenu pour un colis RETURN ; `delivered`,
// `delivered-partially`, `refunded` et `refunded-partially` sur un colis
// RETURN restent « en cours », jamais « revenu ».

import type { DeliveryParcelRole } from '@prisma/client'
import type { ParcelPhase } from '@/lib/delivery/types'

interface StatusInfo {
  /** Étape d'un colis NEW (vers le client). */
  outbound: ParcelPhase
  /** Étape d'un colis RETURN (récupération chez le client). */
  inbound:  ParcelPhase
  /** Colis en retour vers le marchand (pour un colis NEW : livraison échouée). */
  isReturn: boolean
}

const S = (outbound: ParcelPhase, inbound: ParcelPhase = outbound, isReturn = false): StatusInfo => ({ outbound, inbound, isReturn })

/** Statut synthétique d'un colis archivé avant d'être arrivé au bout (annulé). */
export const MDM_ARCHIVED_STATUS = 'archived'

/** Tous les statuts documentés par MDM (liste fournie), plus `archived`. */
export const MDM_STATUSES: Readonly<Record<string, StatusInfo>> = {
  // Préparation, avant tout envoi.
  'out-of-stock':            S('CREATED'),
  'preparing':               S('CREATED'),
  'packaged':                S('CREATED'),
  'ready-for-dispatch':      S('CREATED'),
  // Acheminement.
  'received-by-mdm':         S('IN_TRANSIT'),
  'dispatched':              S('IN_TRANSIT'),
  'received':                S('IN_TRANSIT'),
  'in-transit':              S('IN_TRANSIT'),
  'ready-for-delivery':      S('IN_TRANSIT'),
  'out-for-delivery':        S('IN_TRANSIT'),
  'postponed':               S('IN_TRANSIT'),
  'delivery-attempt-failed': S('IN_TRANSIT'),
  // Livraison définitivement échouée : le colis repart vers le marchand.
  'delivery-failed':         S('IN_TRANSIT', 'IN_TRANSIT', true),
  // Livré au client. Sur un colis RETURN : non documenté, « en cours ».
  'delivered':               S('DELIVERED', 'IN_TRANSIT'),
  'delivered-partially':     S('DELIVERED', 'IN_TRANSIT'),
  // Remboursement / échange créé après livraison : le colis NEW avait été livré.
  'refunded':                S('DELIVERED', 'IN_TRANSIT'),
  'refunded-partially':      S('DELIVERED', 'IN_TRANSIT'),
  // Retour vers le marchand.
  'returning':               S('IN_TRANSIT', 'IN_TRANSIT', true),
  'return-ready':            S('IN_TRANSIT', 'IN_TRANSIT', true),
  'return-received':         S('IN_TRANSIT', 'IN_TRANSIT', true),
  'return-grouped':          S('IN_TRANSIT', 'IN_TRANSIT', true),
  // NEW : livraison échouée revenue (échec) ; RETURN : produit revenu (NON CONFIRMÉ).
  'returned':                S('BACK_TO_VENDOR', 'BACK_TO_VENDOR', true),
  // Récupération chez le client (colis REF-… et colis retour d'échange).
  'refund-pending':          S('CREATED'),
  'exchange-pending':        S('CREATED'),
  'refund-collected':        S('PICKED_UP'),
  'exchange-collected':      S('PICKED_UP'),
  // Fins sans livraison.
  'exchange-failed':         S('FAILED'),
  'lost':                    S('FAILED'),
  [MDM_ARCHIVED_STATUS]:     S('FAILED'),
}

/**
 * Statuts au bout du parcours quel que soit le rôle : un colis archivé dans
 * l'un d'eux n'est PAS annulé (archivage de rangement).
 */
export const MDM_SETTLED_STATUSES: ReadonlySet<string> = new Set([
  'delivered', 'delivered-partially', 'refunded', 'refunded-partially', 'returned', 'lost', 'exchange-failed',
])

/** Colis d'origine livré : statut courant (règle de la vérification). */
export const MDM_DELIVERED_STATUSES: ReadonlySet<string> = new Set([
  'delivered', 'delivered-partially', 'refunded', 'refunded-partially',
])

/** Entrées de l'historique qui datent la livraison (la PREMIÈRE compte). */
export const MDM_DELIVERY_EVENTS: ReadonlySet<string> = new Set(['delivered', 'delivered-partially'])

/** Retour vers le marchand sans livraison (vérification : PARCEL_RETURNED). */
export const MDM_RETURN_STATUSES: ReadonlySet<string> = new Set([
  'delivery-failed', 'returning', 'return-ready', 'return-received', 'return-grouped', 'returned',
])

/** Minuscules, espaces retirés aux bords. */
export function normalizeMdmStatus(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase()
}

/** Statut connu ; undefined : inconnu (historisé sans changer l'état). */
export function mdmStatusInfo(raw: string | null | undefined): StatusInfo | undefined {
  const k = normalizeMdmStatus(raw)
  return k ? MDM_STATUSES[k] : undefined
}

/** Étape d'un colis selon son rôle. `null` : aucun statut ; inconnu : UNKNOWN (« en cours »). */
export function mdmStatusPhase(raw: string | null, role?: DeliveryParcelRole): ParcelPhase {
  if (raw === null || raw.trim() === '') return 'CREATED'
  const info = mdmStatusInfo(raw)
  if (!info) return 'UNKNOWN'
  // Rôle inconnu : lecture prudente, celle d'un colis RETURN (jamais « livré »
  // sans savoir que le colis allait vers le client).
  return role === 'NEW' ? info.outbound : info.inbound
}
