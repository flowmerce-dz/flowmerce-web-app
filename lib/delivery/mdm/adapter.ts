// lib/delivery/mdm/adapter.ts — Flowmerce
//
// MDM Express dans le contrat commun des transporteurs (lib/delivery/types.ts).
// API propre (docs/livraison/mdm-api.md) : MDM n'est ni une société Ecotrack,
// ni NOEST. Tout ce qui est propre à cette API vit dans ce dossier. Serveur
// uniquement.
//
// Identifiants (chiffrés comme ceux des autres transporteurs) :
//   · `apiKey`  clé API (en-tête `x-api-key`), secrète ;
//   · `storeId` ID de la boutique MDM (`STR-…`). Un compte peut avoir des
//               boutiques dans plusieurs pays : seule une boutique algérienne
//               (`DZA`), non désactivée, est acceptée. Son statut (`active`,
//               `inactive`…) n'est PAS exigé : une boutique `inactive` mais
//               non désactivée fonctionne en lecture (vu sur un compte réel).
//
// Capacités : vérification par n° de suivi, échange, remboursement
// (récupération du produit + « Remboursement effectué » par le marchand),
// renvoi après réparation, suivi par interrogation. Pas de webhook.
// Réparation, étape 1 : étape MANUELLE (`manualSteps`), comme Yalidine ; le
// client envoie lui-même le produit et en est prévenu
// (`customerShipsRepairPickup`).
//
// Issue inconnue : MDM ne permet ni de retrouver une opération par sa
// référence, ni d'annuler un échange ou un colis (`noOperationLookup`) :
// jamais recréée, le marchand vérifie dans son espace MDM.

import { z } from 'zod'
import type { DeliveryProviderAdapter } from '@/lib/delivery/types'
import { maskSecret } from '@/lib/delivery/types'
import { findMdmStore, MDM_CARRIER, MDM_COUNTRY, MdmError, type MdmAuth } from './client'
import {
  buildMdmOperation,
  createMdmOperation,
  mdmErrorMessage,
  mdmUncertainMessage,
  previewMdmOperation,
  type MdmOperationRequest,
} from './operations'
import { fetchMdmParcelHistory, fetchMdmParcelStatus, findMdmOriginalShipment, findMdmShipmentByTracking } from './shipments'
import { mdmStatusPhase } from './states'

export const MdmCredentialsSchema = z.object({
  apiKey:  z.string({ required_error: 'Renseignez la clé API.' }).trim()
    .min(1, 'Renseignez la clé API.').max(2048, 'Clé API trop longue.'),
  storeId: z.string({ required_error: 'Renseignez l’ID de boutique.' }).trim()
    .min(1, 'Renseignez l’ID de boutique.').max(64, 'ID de boutique trop long.')
    .regex(/^STR-[A-Za-z0-9._-]+$/, 'L’ID de boutique commence par STR-.'),
})

export type MdmCredentials = z.infer<typeof MdmCredentialsSchema>

/** Motif d'un refus à la connexion (journal) → message au marchand. */
export const MDM_VERIFY_MESSAGES = {
  invalid_key:        `Clé API refusée par ${MDM_CARRIER}. Vérifiez la clé copiée depuis votre espace ${MDM_CARRIER}.`,
  permission_missing: `Cette clé API ${MDM_CARRIER} n’a pas la permission de lire vos boutiques. Ajoutez-la dans votre espace ${MDM_CARRIER}, puis réessayez.`,
  store_not_found:    `Boutique introuvable pour cette clé API ${MDM_CARRIER}. Vérifiez l’ID de boutique (STR-…).`,
  store_not_dz:       `Cette boutique ${MDM_CARRIER} n’est pas en Algérie : seules les boutiques algériennes sont prises en charge.`,
  store_disabled:     `Cette boutique est désactivée chez ${MDM_CARRIER}. Réactivez-la dans votre espace ${MDM_CARRIER}, ou choisissez-en une autre.`,
  rate_limited:       `Quota de requêtes ${MDM_CARRIER} atteint. Réessayez dans une minute.`,
  unreachable:        `${MDM_CARRIER} injoignable, réessayez.`,
  unexpected:         `Réponse inattendue de ${MDM_CARRIER}. Réessayez.`,
} as const

export type MdmVerifyReason = keyof typeof MDM_VERIFY_MESSAGES

const auth = (c: MdmCredentials): MdmAuth => ({ apiKey: c.apiKey, storeId: c.storeId })

/** Raison d'un échec de lecture des boutiques. */
function verifyReason(err: unknown): MdmVerifyReason {
  if (!(err instanceof MdmError)) return 'unexpected'
  if (err.permissionMissing) return 'permission_missing'
  switch (err.code) {
    case 'unauthorized': return 'invalid_key'
    case 'rate_limited': return 'rate_limited'
    case 'timeout':
    case 'unreachable':  return 'unreachable'
    default:             return 'unexpected'
  }
}

export const mdmAdapter: DeliveryProviderAdapter<MdmCredentials, MdmOperationRequest> = {
  capabilities: {
    verifyShipment: true,
    exchange:       true,
    // Récupération du produit + remboursement fait par le marchand.
    refund:         true,
    // Étape 1 de la réparation : manuelle (`manualSteps`), aucun appel à MDM.
    repairPickup:   false,
    resend:         true,
    autoWebhook:    false,
    polling:        true,
  },

  credentialsSchema: MdmCredentialsSchema,

  // Réparation, étape 1 : le client envoie lui-même le produit, le marchand
  // confirme la réception.
  manualSteps:       { REPAIR_PICKUP: 'PRODUCT_RECEIVED' },
  customerShipsRepairPickup: true,
  // Échange : le marchand confirme le retour de l'ancien produit.
  // Remboursement : MDM récupère le produit, le marchand rend l'argent.
  parcelManualSteps: { EXCHANGE: 'PRODUCT_RECEIVED', REFUND: 'REFUND_PAID' },
  noOperationLookup: true,
  uncertainMessage:  mdmUncertainMessage,

  async verify(credentials) {
    try {
      const store = await findMdmStore(auth(credentials), credentials.storeId)
      if (!store) return { ok: false, reason: 'store_not_found', message: MDM_VERIFY_MESSAGES.store_not_found }
      if (store.country !== MDM_COUNTRY) return { ok: false, reason: 'store_not_dz', message: MDM_VERIFY_MESSAGES.store_not_dz }
      if (store.disabled) return { ok: false, reason: 'store_disabled', message: MDM_VERIFY_MESSAGES.store_disabled }
      return { ok: true, accountName: store.name }
    } catch (err) {
      const reason = verifyReason(err)
      return { ok: false, reason, message: MDM_VERIFY_MESSAGES[reason] }
    }
  },

  display(credentials) {
    return [
      { label: 'Clé API',  value: maskSecret(credentials.apiKey) },
      { label: 'Boutique', value: credentials.storeId },
    ]
  },

  messages: {
    credentialsUnreadable: `Les identifiants ${MDM_CARRIER} ne peuvent plus être lus. Reconnectez ${MDM_CARRIER} dans Intégration livraison.`,
  },
  errorMessage: mdmErrorMessage,

  findOriginalShipment:   (credentials, orderId, opts) => findMdmOriginalShipment(auth(credentials), orderId, opts),
  // Portail de retour sans compte : GET parcel par n° de suivi.
  findShipmentByTracking: (credentials, tracking, opts) => findMdmShipmentByTracking(auth(credentials), tracking, opts),

  previewOperation:   (credentials, type, target) => previewMdmOperation(auth(credentials), type, target),
  buildOperation:     (credentials, type, input) => buildMdmOperation(auth(credentials), type, input),
  createOperation:    (credentials, _type, request) => createMdmOperation(auth(credentials), request),
  operationReference: (request) => request.reference,
  // Aucune recherche par référence chez MDM.
  findExistingOperation: async () => null,

  parcelPhase:        mdmStatusPhase,
  fetchParcelStatus:  (credentials, tracking) => fetchMdmParcelStatus(auth(credentials), tracking),
  fetchParcelHistory: (credentials, tracking, opts) => fetchMdmParcelHistory(auth(credentials), tracking, opts),
}
