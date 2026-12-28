// lib/delivery/noest/adapter.ts — Flowmerce
//
// NOEST Express dans le contrat commun des transporteurs (lib/delivery/types.ts).
// API propre (docs/livraison/noest-api.md) : NOEST n'est PAS une société
// Ecotrack. Tout ce qui est propre à cette API vit dans ce dossier. Serveur
// uniquement.
//
// Identifiants (chiffrés comme ceux des autres transporteurs) :
//   · `apiToken`     API Token (NOEST › Compte › API) ;
//   · `userGuid`     User GUID (même page). Aucun format imposé. Vérifié au
//                    premier envoi seulement : GET /fees ne teste que le token ;
//   · `selfValidate` réglage « Je valide moi-même dans NOEST » (désactivé par
//                    défaut) : Flowmerce n'appelle pas valid/order.
//
// Capacités : vérification par n° de suivi (pas de recherche par référence),
// échange (type 2), remboursement (pick-up + étape « Remboursement
// effectué »), réparation (pick-up puis livraison), suivi par interrogation
// (get/trackings/info par lots de 50). Pas de webhook (non documenté).
//
// Issue inconnue (délai dépassé, « Colis déja existant ») : NOEST ne permet
// pas de retrouver une commande par sa référence (`noOperationLookup`) :
// l'opération n'est jamais recréée, le marchand vérifie « Prêt à expédier ».

import { z } from 'zod'
import type { DeliveryProviderAdapter } from '@/lib/delivery/types'
import { maskSecret } from '@/lib/delivery/types'
import { NOEST_CARRIER, NOEST_TRACKINGS_BATCH, verifyNoestToken, type NoestAuth } from './client'
import {
  buildNoestOperation,
  createNoestOperation,
  noestErrorMessage,
  noestUncertainMessage,
  previewNoestOperation,
  validateNoestParcel,
  type NoestOperationRequest,
} from './operations'
import {
  fetchNoestParcelHistories,
  fetchNoestParcelHistory,
  fetchNoestParcelStatus,
  findNoestOriginalShipment, findNoestShipmentByTracking,
} from './shipments'
import { NOEST_PENDING_VALIDATION_EVENT, noestEventPhase, normalizeNoestEvent } from './states'

/** Case à cocher : présente (« on », « 1 », « true ») = cochée ; absente = non. */
const checkbox = z.preprocess(
  (v) => v === true || v === 1 || (typeof v === 'string' && ['on', '1', 'true'].includes(v.trim().toLowerCase())),
  z.boolean(),
)

export const NoestCredentialsSchema = z.object({
  apiToken:     z.string({ required_error: 'Renseignez l’API Token.' }).trim()
    .min(1, 'Renseignez l’API Token.').max(2048, 'API Token trop long.'),
  // Aucun format imposé au GUID (seule la longueur est bornée).
  userGuid:     z.string({ required_error: 'Renseignez le User GUID.' }).trim()
    .min(1, 'Renseignez le User GUID.').max(255, 'User GUID trop long.'),
  selfValidate: checkbox,
})

export type NoestCredentials = z.infer<typeof NoestCredentialsSchema>

export const NOEST_PENDING_VALIDATION_LABEL = 'À valider dans NOEST'

const auth = (c: NoestCredentials): NoestAuth => ({ apiToken: c.apiToken, userGuid: c.userGuid })

export const noestAdapter: DeliveryProviderAdapter<NoestCredentials, NoestOperationRequest> = {
  capabilities: {
    verifyShipment: true,
    exchange:       true,
    // Pick-up + remboursement fait par le marchand.
    refund:         true,
    repairPickup:   true,
    resend:         true,
    autoWebhook:    false,
    polling:        true,
  },

  // Entrée plus large que la sortie (case à cocher : « on » ou absente).
  credentialsSchema: NoestCredentialsSchema as unknown as z.ZodType<NoestCredentials>,

  // Remboursement : le livreur récupère le produit, le marchand rend l'argent.
  // Échange : un seul colis ; l'ancien produit est confirmé reçu par le marchand.
  parcelManualSteps: { REFUND: 'REFUND_PAID', EXCHANGE: 'PRODUCT_RECEIVED' },
  exchangeReturnOptional: true,
  noOperationLookup: true,
  uncertainMessage: noestUncertainMessage,

  async verify(credentials) {
    const res = await verifyNoestToken(auth(credentials)).catch(() => ({ ok: false as const, reason: 'unexpected' as const }))
    if (res.ok) return res
    const messages = {
      invalid_key:  `API Token refusé par ${NOEST_CARRIER}. Vérifiez le token (Compte › API).`,
      rate_limited: `Quota de requêtes ${NOEST_CARRIER} atteint. Réessayez dans une minute.`,
      unreachable:  `${NOEST_CARRIER} injoignable, réessayez`,
      unexpected:   `Réponse inattendue de ${NOEST_CARRIER}. Réessayez.`,
    } as const
    return { ok: false, reason: res.reason, message: messages[res.reason] }
  },

  display(credentials) {
    return [
      { label: 'API Token',  value: maskSecret(credentials.apiToken) },
      { label: 'User GUID',  value: `${maskSecret(credentials.userGuid)} (vérifié au premier envoi)` },
      { label: 'Validation', value: credentials.selfValidate ? 'Par vous, dans NOEST' : 'Automatique par Flowmerce' },
    ]
  },

  messages: {
    credentialsUnreadable: `Les identifiants ${NOEST_CARRIER} ne peuvent plus être lus. Reconnectez ${NOEST_CARRIER} dans Intégration livraison.`,
  },
  errorMessage: noestErrorMessage,

  findOriginalShipment: (credentials, orderId, opts) => findNoestOriginalShipment(auth(credentials), orderId, opts),
  // Portail de retour sans compte : POST get/trackings/info.
  findShipmentByTracking: (credentials, tracking, opts) => findNoestShipmentByTracking(auth(credentials), tracking, opts),

  previewOperation: (credentials, type, target) => previewNoestOperation(auth(credentials), type, target),
  buildOperation:   (credentials, type, input) => buildNoestOperation(auth(credentials), type, input, credentials.selfValidate),
  createOperation:  (credentials, _type, request) => createNoestOperation(auth(credentials), request),
  operationReference: (request) => request.order.reference,
  // Aucune recherche par référence chez NOEST (doc §3.4).
  findExistingOperation: async () => null,

  validateParcel: (credentials, tracking) => validateNoestParcel(auth(credentials), tracking),
  parcelAwaitingValidation: (raw) => normalizeNoestEvent(raw) === NOEST_PENDING_VALIDATION_EVENT,

  parcelPhase: noestEventPhase,
  parcelStateLabel: (raw) =>
    normalizeNoestEvent(raw) === NOEST_PENDING_VALIDATION_EVENT ? NOEST_PENDING_VALIDATION_LABEL : null,

  fetchParcelStatus:    (credentials, tracking) => fetchNoestParcelStatus(auth(credentials), tracking),
  fetchParcelHistory:   (credentials, tracking, opts) => fetchNoestParcelHistory(auth(credentials), tracking, opts),
  fetchParcelHistories: (credentials, trackings, opts) => fetchNoestParcelHistories(auth(credentials), trackings, opts),
  historyBatchSize:     NOEST_TRACKINGS_BATCH,
}
