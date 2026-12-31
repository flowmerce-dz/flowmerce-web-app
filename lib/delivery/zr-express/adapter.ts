// lib/delivery/zr-express/adapter.ts — Flowmerce
//
// ZR Express dans le contrat commun des transporteurs (lib/delivery/types.ts).
// Premier implémenteur : tout ce qui est propre à ZR vit dans ce dossier.
// Serveur uniquement.

import { z } from 'zod'
import { maskSecret, type DeliveryProviderAdapter } from '@/lib/delivery/types'
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  getWebhookSecret,
  searchProducts,
  verifyCredentials,
  ZR_WEBHOOK_EVENT_TYPES,
  type ZrAuth,
} from './client'
import { zrWebhookUrl } from './config'
import {
  buildZrOperation,
  createZrOperation,
  findExistingZrOperation,
  previewZrOperation,
  zrErrorMessage,
  type ZrOperationRequest,
} from './operations'
import { fetchZrParcelStatus, findZrOriginalShipment, findZrShipmentByTracking } from './shipments'
import { zrStatePhase } from './states'

export const ZrExpressCredentialsSchema = z.object({
  secretKey: z.string().trim().min(1, 'Renseignez la Secret Key.').max(1024, 'Secret Key trop longue.'),
  tenantId:  z.string().trim().min(1, 'Renseignez le Tenant ID.').max(128, 'Tenant ID trop long.'),
})

export type ZrExpressCredentials = z.infer<typeof ZrExpressCredentialsSchema>

const MESSAGES = {
  invalid_key:     'Clé API invalide ou expirée',
  tenant_mismatch: 'Tenant ID ne correspond pas à cette clé',
  unreachable:     'ZR Express injoignable, réessayez',
  rate_limited:    'Trop de requêtes vers ZR Express. Réessayez dans une minute.',
  unexpected:      'Réponse inattendue de ZR Express. Réessayez.',
} as const

const auth = ({ secretKey, tenantId }: ZrExpressCredentials): Required<ZrAuth> => ({ secretKey, tenantId })

export const zrExpressAdapter: DeliveryProviderAdapter<ZrExpressCredentials, ZrOperationRequest> = {
  capabilities: {
    verifyShipment: true,
    exchange:       true,
    refund:         true,
    repairPickup:   false,
    resend:         true,
    autoWebhook:    true,
    polling:        true,
  },

  credentialsSchema: ZrExpressCredentialsSchema,

  // Réparation, étape 1 : ZR n'a pas de récupération sans argent rendu
  // (POST /parcels/refund refuse un montant à 0). Le marchand fait revenir le
  // produit lui-même, puis confirme sa réception.
  manualSteps: { REPAIR_PICKUP: 'PRODUCT_RECEIVED' },

  async verify({ secretKey, tenantId }) {
    const res = await verifyCredentials(secretKey, tenantId)
    if (res.ok) return res
    return { ok: false, reason: res.reason, message: MESSAGES[res.reason] }
  },

  display({ secretKey, tenantId }) {
    return [
      { label: 'Tenant ID',  value: tenantId },
      { label: 'Secret Key', value: maskSecret(secretKey) },
    ]
  },

  messages: {
    credentialsUnreadable: 'Les identifiants ZR enregistrés ne peuvent plus être lus. Reconnectez ZR Express.',
  },
  errorMessage: zrErrorMessage,

  findOriginalShipment: (credentials, orderId, options) => findZrOriginalShipment(auth(credentials), orderId, options),
  // Portail de retour sans compte : POST /parcels/search sur trackingNumber.
  findShipmentByTracking: (credentials, tracking, options) => findZrShipmentByTracking(auth(credentials), tracking, options),

  previewOperation: (credentials, type, target) => previewZrOperation(auth(credentials), type, target),
  buildOperation:   (credentials, type, input) => buildZrOperation(auth(credentials), type, input),
  createOperation:  (credentials, _type, request) => createZrOperation(auth(credentials), request),
  operationReference: (request) => request.externalId,
  findExistingOperation: (credentials, type, { reference, signal }) =>
    findExistingZrOperation(auth(credentials), type, reference, { signal }),
  searchCatalog:    (credentials, keyword) => searchProducts(auth(credentials), keyword),

  parcelPhase:       zrStatePhase,
  fetchParcelStatus: (credentials, externalParcelId) => fetchZrParcelStatus(auth(credentials), externalParcelId),

  webhook: {
    mode:       'auto',
    webhookUrl: zrWebhookUrl,

    async register(credentials, { url, integrationId }) {
      const a = auth(credentials)
      const endpointId = await createWebhookEndpoint(a, {
        url,
        description: 'Flowmerce — suivi des opérations de réclamation',
        eventTypes:  ZR_WEBHOOK_EVENT_TYPES,
        headers:     { 'X-Flowmerce-Integration': integrationId },
      })
      try {
        return { endpointId, secret: await getWebhookSecret(a, endpointId) }
      } catch (err) {
        // Un endpoint sans secret connu enverrait des événements invérifiables.
        await deleteWebhookEndpoint(a, endpointId).catch(() => {})
        throw err
      }
    },

    async unregister(credentials, endpointId) {
      await deleteWebhookEndpoint(auth(credentials), endpointId)
    },
  },
}
