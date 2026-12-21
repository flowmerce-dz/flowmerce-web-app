// lib/delivery/zimou/adapter.ts — Flowmerce
//
// Zimou Express dans le contrat commun des transporteurs
// (lib/delivery/types.ts). Tout ce qui est propre à cette API vit dans ce
// dossier (docs/livraison/zimou-api.md). Serveur uniquement.
//
// Identifiants : un seul token API (dashboard Zimou > Profile > API token),
// chiffré comme ceux des autres transporteurs. Vérifié par GET /v3/user.
//
// Capacités :
//   · vérification du colis d'origine : au mieux (pas de filtre `order_id`
//     documenté, recherche générique puis correspondance exacte) ;
//   · échange : construit, mais DÉSACTIVÉ par défaut (ZIMOU_EXCHANGE_ENABLED,
//     lu à chaque appel) ; désactivé, il n'est jamais proposé au marchand ;
//   · renvoi après réparation : nouveau colis classique ;
//   · suivi par interrogation (GET /v3/packages/{id}/histories) : à
//     l'ouverture d'une réclamation et une fois par jour
//     (lib/delivery/parcel-polling.ts). Les webhooks Zimou ne se déclarent que
//     depuis le dashboard (pas d'API) : non utilisés.
// Sans API, donc étapes manuelles du marchand : le remboursement
// (« Remboursement effectué ») et la réparation, étape 1 (« Produit reçu »).

import { z } from 'zod'
import { DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import { maskSecret, type DeliveryProviderAdapter } from '@/lib/delivery/types'
import { verifyZimouCredentials, type ZimouAuth, type ZimouPackageInput } from './client'
import { zimouExchangeEnabled } from './config'
import {
  buildZimouOperation,
  createZimouOperation,
  findExistingZimouOperation,
  previewZimouOperation,
  zimouErrorMessage,
} from './operations'
import { fetchZimouParcelHistory, fetchZimouParcelStatus, findZimouOriginalShipment, findZimouShipmentByTracking } from './shipments'
import { zimouStatusPhase } from './states'

export const ZimouCredentialsSchema = z.object({
  apiToken: z.string().trim().min(1, 'Renseignez le token API.').max(2048, 'Token API trop long.'),
})

export type ZimouCredentials = z.infer<typeof ZimouCredentialsSchema>

const CARRIER = DELIVERY_PROVIDERS.ZIMOU.label

const MESSAGES = {
  invalid_key:  `Token API refusé par ${CARRIER}`,
  unreachable:  `${CARRIER} injoignable, réessayez`,
  rate_limited: `Quota de requêtes ${CARRIER} atteint. Réessayez dans une minute.`,
  unexpected:   `Réponse inattendue de ${CARRIER}. Réessayez.`,
} as const

const auth = ({ apiToken }: ZimouCredentials): ZimouAuth => ({ apiToken })

export const zimouAdapter: DeliveryProviderAdapter<ZimouCredentials, ZimouPackageInput> = {
  capabilities: {
    verifyShipment: true,
    // Lu à chaque appel (availableActions, operations.ts) : le réglage
    // s'applique sans redéploiement du code.
    get exchange() { return zimouExchangeEnabled() },
    refund:         false,
    repairPickup:   false,
    resend:         true,
    autoWebhook:    false,
    polling:        true,
  },

  credentialsSchema: ZimouCredentialsSchema,

  manualSteps: {
    REFUND:        'REFUND_PAID',
    REPAIR_PICKUP: 'PRODUCT_RECEIVED',
  },
  // Colis retour d'un échange non suivi : l'échange se termine à la livraison du nouveau colis.
  exchangeReturnOptional: true,

  async verify(credentials) {
    const res = await verifyZimouCredentials(auth(credentials))
    if (res.ok) return res
    return { ok: false, reason: res.reason, message: MESSAGES[res.reason] }
  },

  display({ apiToken }) {
    return [{ label: 'Token API', value: maskSecret(apiToken) }]
  },

  messages: {
    credentialsUnreadable: `Le token ${CARRIER} enregistré ne peut plus être lu. Reconnectez ${CARRIER}.`,
  },
  errorMessage: zimouErrorMessage,

  findOriginalShipment: (credentials, orderId, options) => findZimouOriginalShipment(auth(credentials), orderId, options),
  // Portail de retour sans compte : GET /v3/packages?filter[tracking_code]=.
  findShipmentByTracking: (credentials, tracking, options) => findZimouShipmentByTracking(auth(credentials), tracking, options),

  previewOperation: (credentials, type, target) => previewZimouOperation(auth(credentials), type, target),
  buildOperation:   (credentials, type, input) => buildZimouOperation(auth(credentials), type, input),
  createOperation:  (credentials, _type, request) => createZimouOperation(auth(credentials), request),
  operationReference:    (request) => request.order_id,
  findExistingOperation: (credentials, _type, { reference }) => findExistingZimouOperation(auth(credentials), reference),

  parcelPhase:        zimouStatusPhase,
  fetchParcelStatus:  (credentials, id) => fetchZimouParcelStatus(auth(credentials), id),
  fetchParcelHistory: (credentials, id, options) => fetchZimouParcelHistory(auth(credentials), id, options),
}
