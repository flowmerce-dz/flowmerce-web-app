// lib/delivery/ecom-delivery/adapter.ts — Flowmerce
//
// E-com Delivery dans le contrat commun des transporteurs (lib/delivery/types.ts).
// API propre (docs/livraison/ecom-delivery-api.md) : tout ce qui lui est propre
// vit dans ce dossier. Serveur uniquement.
//
// Identifiants (chiffrés comme ceux des autres transporteurs), dans l'espace
// E-com Delivery, page Développement › Identifiants API :
//   · `apiKey`      KEY, fixe pour un compte (en-tête `X-API-Key`) ;
//   · `apiToken`    Token, que le marchand peut régénérer (`X-API-Token`) ;
//   · `selfConfirm` réglage « Je confirme moi-même » (désactivé par défaut) :
//                   les colis restent « En Préparation », encore modifiables.
//
// Capacités : vérification par n° de suivi, sinon par n° de commande
// (`id_externe`) ; échange et renvoi après réparation ; suivi par interrogation
// (POST /colis/historique, par lots de 40). Remboursement et réparation étape 1 :
// étapes manuelles, l'API n'a aucun enlèvement chez le client.
//
// Pas de webhook déclaré (`autoWebhook: false`) alors que l'API le permet :
// un compte n'a qu'UN SEUL abonnement, `PUT /webhook` remplacerait celui que
// la boutique du marchand utilise peut-être déjà.

import { z } from 'zod'
import { maskSecret, type DeliveryProviderAdapter } from '@/lib/delivery/types'
import { ECOM_CARRIER, ECOM_HISTORY_BATCH, EcomError, getEcomAccount, type EcomAuth, type EcomParcelInput } from './client'
import {
  buildEcomOperation,
  createEcomOperation,
  ecomErrorMessage,
  findExistingEcomOperation,
  previewEcomOperation,
} from './operations'
import {
  fetchEcomParcelHistories,
  fetchEcomParcelHistory,
  fetchEcomParcelStatus,
  findEcomOriginalShipment,
  findEcomShipmentByTracking,
} from './shipments'
import { ECOM_PENDING_STATE, ecomStatePhase, normalizeEcomLabel } from './states'

/** Case à cocher : présente (« on », « 1 », « true ») = cochée ; absente = non. */
const checkbox = z.preprocess(
  (v) => v === true || v === 1 || (typeof v === 'string' && ['on', '1', 'true'].includes(v.trim().toLowerCase())),
  z.boolean(),
)

/** Valeur d'un en-tête HTTP : ni espace, ni caractère de contrôle ou accentué. */
const secret = (label: string) => z.string({ required_error: `Renseignez ${label}.` }).trim()
  .min(1, `Renseignez ${label}.`)
  .max(512, 'Valeur trop longue.')
  .regex(/^[\x21-\x7E]+$/, 'Valeur invalide : copiez-la sans espace.')

export const EcomCredentialsSchema = z.object({
  apiKey:      secret('la KEY'),
  apiToken:    secret('le Token'),
  selfConfirm: checkbox,
})

export type EcomCredentials = z.infer<typeof EcomCredentialsSchema>

export const ECOM_PENDING_LABEL = `À confirmer dans ${ECOM_CARRIER}`

const VERIFY_MESSAGES = {
  invalid_key:  `KEY ou Token refusé par ${ECOM_CARRIER}. Vérifiez les deux valeurs dans Développement › Identifiants API.`,
  rate_limited: `Quota de requêtes ${ECOM_CARRIER} atteint. Réessayez dans une minute.`,
  unreachable:  `${ECOM_CARRIER} injoignable, réessayez.`,
  unexpected:   `Réponse inattendue de ${ECOM_CARRIER}. Réessayez.`,
} as const

function verifyReason(err: unknown): keyof typeof VERIFY_MESSAGES {
  if (!(err instanceof EcomError)) return 'unexpected'
  switch (err.code) {
    case 'unauthorized': return 'invalid_key'
    case 'rate_limited': return 'rate_limited'
    case 'timeout':
    case 'unreachable':  return 'unreachable'
    default:             return 'unexpected'
  }
}

const auth = (c: EcomCredentials): EcomAuth => ({ apiKey: c.apiKey, apiToken: c.apiToken })

export const ecomDeliveryAdapter: DeliveryProviderAdapter<EcomCredentials, EcomParcelInput> = {
  capabilities: {
    verifyShipment: true,
    exchange:       true,
    refund:         false,
    repairPickup:   false,
    resend:         true,
    autoWebhook:    false,
    polling:        true,
  },

  // Entrée plus large que la sortie (case à cocher : « on » ou absente).
  credentialsSchema: EcomCredentialsSchema as unknown as z.ZodType<EcomCredentials>,

  // Aucun enlèvement chez le client dans l'API : le marchand rembourse
  // lui-même, ou fait revenir le produit puis confirme sa réception.
  manualSteps: {
    REFUND:        'REFUND_PAID',
    REPAIR_PICKUP: 'PRODUCT_RECEIVED',
  },
  // Échange : un seul colis connu ; le marchand confirme le retour de l'ancien produit.
  parcelManualSteps:      { EXCHANGE: 'PRODUCT_RECEIVED' },
  exchangeReturnOptional: true,

  async verify(credentials) {
    try {
      const account = await getEcomAccount(auth(credentials))
      return { ok: true, accountName: account.name }
    } catch (err) {
      const reason = verifyReason(err)
      return { ok: false, reason, message: VERIFY_MESSAGES[reason] }
    }
  },

  display({ apiKey, apiToken, selfConfirm }) {
    return [
      { label: 'KEY',   value: maskSecret(apiKey) },
      { label: 'Token', value: maskSecret(apiToken) },
      { label: 'Confirmation des colis', value: selfConfirm ? `Par vous, dans ${ECOM_CARRIER}` : 'Automatique' },
    ]
  },

  messages: {
    credentialsUnreadable: `Les identifiants ${ECOM_CARRIER} enregistrés ne peuvent plus être lus. Reconnectez ${ECOM_CARRIER}.`,
  },
  errorMessage: ecomErrorMessage,

  findOriginalShipment:   (credentials, orderId, options) => findEcomOriginalShipment(auth(credentials), orderId, options),
  // Portail de retour sans compte : GET /colis/{tracking}.
  findShipmentByTracking: (credentials, tracking, options) => findEcomShipmentByTracking(auth(credentials), tracking, options),

  previewOperation:   (credentials, type, target) => previewEcomOperation(auth(credentials), type, target),
  buildOperation:     (credentials, type, input) => buildEcomOperation(auth(credentials), type, input, credentials.selfConfirm),
  createOperation:    (credentials, _type, request) => createEcomOperation(auth(credentials), request),
  operationReference: (request) => request.id_externe,
  findExistingOperation: (credentials, _type, { reference, signal }) =>
    findExistingEcomOperation(auth(credentials), reference, { signal }),

  parcelPhase:      (raw) => ecomStatePhase(raw),
  parcelStateLabel: (raw) => (normalizeEcomLabel(raw) === normalizeEcomLabel(ECOM_PENDING_STATE) ? ECOM_PENDING_LABEL : null),

  fetchParcelStatus:    (credentials, tracking) => fetchEcomParcelStatus(auth(credentials), tracking),
  fetchParcelHistory:   (credentials, tracking, options) => fetchEcomParcelHistory(auth(credentials), tracking, options),
  fetchParcelHistories: (credentials, trackings, options) => fetchEcomParcelHistories(auth(credentials), trackings, options),
  historyBatchSize:     ECOM_HISTORY_BATCH,
}
