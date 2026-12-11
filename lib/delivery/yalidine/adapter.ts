// lib/delivery/yalidine/adapter.ts — Flowmerce
//
// Yalidine dans le contrat commun des transporteurs (lib/delivery/types.ts).
// Tout ce qui est propre à Yalidine vit dans ce dossier. Serveur uniquement.
//
// Capacités : vérification d'un colis, échange et renvoi (point relais
// uniquement), suivi par interrogation. Pas de webhook déclarable par l'API
// (Yalidine ne les crée que depuis son portail).
// Sans API Yalidine, donc étapes manuelles du marchand : le remboursement
// (« Remboursement effectué ») et la réparation, étape 1 (« Produit reçu »).

import { z } from 'zod'
import { maskSecret, type DeliveryProviderAdapter } from '@/lib/delivery/types'
import { verifyYalidineCredentials, type YalidineAuth, type YalidineParcelInput } from './client'
import {
  buildYalidineOperation,
  createYalidineOperation,
  findYalidineExchangeReturnParcel,
  previewYalidineOperation,
  yalidineErrorMessage,
} from './operations'
import { fetchYalidineParcelHistory, fetchYalidineParcelStatus, findYalidineOriginalShipment } from './shipments'
import { yalidineStatusPhase } from './states'

export const YalidineCredentialsSchema = z.object({
  apiId:    z.string().trim().min(1, 'Renseignez l’API ID.').max(256, 'API ID trop long.'),
  apiToken: z.string().trim().min(1, 'Renseignez l’API token.').max(1024, 'API token trop long.'),
})

export type YalidineCredentials = z.infer<typeof YalidineCredentialsSchema>

const MESSAGES = {
  invalid_key:  'API ID ou API token refusé par Yalidine',
  unreachable:  'Yalidine injoignable, réessayez',
  rate_limited: 'Quota de requêtes Yalidine atteint. Réessayez dans une minute.',
  unexpected:   'Réponse inattendue de Yalidine. Réessayez.',
} as const

const auth = ({ apiId, apiToken }: YalidineCredentials): YalidineAuth => ({ apiId, apiToken })

export const yalidineAdapter: DeliveryProviderAdapter<YalidineCredentials, YalidineParcelInput> = {
  capabilities: {
    verifyShipment: true,
    exchange:       true,
    refund:         false,
    repairPickup:   false,
    resend:         true,
    autoWebhook:    false,
    polling:        true,
  },

  credentialsSchema: YalidineCredentialsSchema,
  // Téléphone masqué sur le colis : celui de la réclamation est le seul connu.
  requiresCustomerPhone: true,

  manualSteps: {
    REFUND:        'REFUND_PAID',
    REPAIR_PICKUP: 'PRODUCT_RECEIVED',
  },
  stopdeskOnly:           true,
  exchangeReturnOptional: true,

  async verify(credentials) {
    const res = await verifyYalidineCredentials(auth(credentials))
    if (res.ok) return res
    return { ok: false, reason: res.reason, message: MESSAGES[res.reason] }
  },

  display({ apiId, apiToken }) {
    return [
      { label: 'API ID',    value: apiId },
      { label: 'API token', value: maskSecret(apiToken) },
    ]
  },

  messages: {
    credentialsUnreadable: 'Les identifiants Yalidine enregistrés ne peuvent plus être lus. Reconnectez Yalidine.',
  },
  errorMessage: yalidineErrorMessage,

  findOriginalShipment: (credentials, orderId, options) => findYalidineOriginalShipment(auth(credentials), orderId, options),

  previewOperation: (credentials, type, target) => previewYalidineOperation(auth(credentials), type, target),
  buildOperation:   (credentials, type, input) => buildYalidineOperation(auth(credentials), type, input),
  createOperation:  (credentials, _type, request) => createYalidineOperation(auth(credentials), request),

  parcelPhase:       yalidineStatusPhase,
  fetchParcelStatus: (credentials, tracking) => fetchYalidineParcelStatus(auth(credentials), tracking),
  // Pas de webhook déclarable : suivi par GET /histories (lib/delivery/parcel-polling.ts).
  fetchParcelHistory: (credentials, tracking, options) => fetchYalidineParcelHistory(auth(credentials), tracking, options),
  // Colis retour d'échange introuvable à la création : recherché à chaque rafraîchissement.
  findExchangeReturnParcel: (credentials, tracking, options) =>
    findYalidineExchangeReturnParcel(auth(credentials), tracking, options),
}
