// lib/delivery/yalidine/adapter.ts — Flowmerce
//
// Famille Yalidine dans le contrat commun des transporteurs
// (lib/delivery/types.ts). Tout ce qui est propre à cette API vit dans ce
// dossier. Serveur uniquement.
//
// Guepex expose exactement la même API que Yalidine sous une autre URL de base
// (https://api.guepex.app/v1/) : même authentification, quotas, endpoints,
// champs et statuts. `createYalidineFamilyAdapter` produit l'adaptateur d'un
// transporteur de la famille ; seuls changent l'URL appelée et le nom affiché
// au marchand. Yalidine (ici) et Guepex (lib/delivery/guepex/adapter.ts) en
// sont deux instances.
//
// Capacités : vérification d'un colis, échange et renvoi (point relais
// uniquement), suivi par interrogation. Pas de webhook déclarable par l'API
// (le transporteur ne les crée que depuis son portail).
// Sans API, donc étapes manuelles du marchand : le remboursement
// (« Remboursement effectué ») et la réparation, étape 1 (« Produit reçu »).

import { z } from 'zod'
import type { DeliveryProvider } from '@prisma/client'
import { DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import { maskSecret, type DeliveryProviderAdapter } from '@/lib/delivery/types'
import {
  verifyYalidineCredentials,
  YALIDINE_API,
  type YalidineAuth,
  type YalidineFamilyApi,
  type YalidineParcelInput,
} from './client'
import {
  buildYalidineOperation,
  createYalidineOperation,
  fetchYalidinePickupDesk,
  findExistingYalidineOperation,
  findYalidineExchangeReturnParcel,
  previewYalidineOperation,
  yalidineErrorMessage,
} from './operations'
import {
  fetchYalidineParcelHistory,
  fetchYalidineParcelStatus,
  findYalidineOriginalShipment,
  findYalidineShipmentByTracking,
} from './shipments'
import { yalidineStatusPhase } from './states'

export const YalidineCredentialsSchema = z.object({
  apiId:    z.string().trim().min(1, 'Renseignez l’API ID.').max(256, 'API ID trop long.'),
  apiToken: z.string().trim().min(1, 'Renseignez l’API token.').max(1024, 'API token trop long.'),
})

export type YalidineCredentials = z.infer<typeof YalidineCredentialsSchema>

export interface YalidineFamilyOptions<P extends DeliveryProvider> {
  /** Valeur de l'enum `DeliveryProvider` servie par cet adaptateur. */
  provider:    P
  /** Nom affiché au marchand (« Yalidine », « Guepex »). */
  displayName: string
  /** URL de base de l'API, terminée par « / » (https://api.<transporteur>.app/v1/). */
  baseUrl:     string
}

export type YalidineFamilyAdapter<P extends DeliveryProvider = DeliveryProvider> =
  DeliveryProviderAdapter<YalidineCredentials, YalidineParcelInput> & { readonly provider: P }

/** Adaptateur d'un transporteur de la famille Yalidine (même API, URL de base propre). */
export function createYalidineFamilyAdapter<P extends DeliveryProvider>(
  { provider, displayName, baseUrl }: YalidineFamilyOptions<P>,
): YalidineFamilyAdapter<P> {
  const api: YalidineFamilyApi = { baseUrl: new URL(baseUrl).toString(), name: displayName }
  // L'URL de base vient de l'adaptateur, jamais des identifiants enregistrés
  // (le schéma n'en lit que apiId et apiToken).
  const auth = ({ apiId, apiToken }: YalidineCredentials): YalidineAuth => ({ apiId, apiToken, api })

  const messages = {
    invalid_key:  `API ID ou API token refusé par ${displayName}`,
    unreachable:  `${displayName} injoignable, réessayez`,
    rate_limited: `Quota de requêtes ${displayName} atteint. Réessayez dans une minute.`,
    unexpected:   `Réponse inattendue de ${displayName}. Réessayez.`,
  } as const

  return {
    provider,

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
      // GET /wilayas sur l'URL de ce transporteur.
      const res = await verifyYalidineCredentials(auth(credentials))
      if (res.ok) return res
      return { ok: false, reason: res.reason, message: messages[res.reason] }
    },

    display({ apiId, apiToken }) {
      return [
        { label: 'API ID',    value: apiId },
        { label: 'API token', value: maskSecret(apiToken) },
      ]
    },

    messages: {
      credentialsUnreadable: `Les identifiants ${displayName} enregistrés ne peuvent plus être lus. Reconnectez ${displayName}.`,
    },
    errorMessage: (err, phase) => yalidineErrorMessage(err, phase, displayName),

    findOriginalShipment: (credentials, orderId, options) => findYalidineOriginalShipment(auth(credentials), orderId, options),
    // Portail de retour sans compte : GET /parcels/:tracking.
    findShipmentByTracking: (credentials, tracking, options) => findYalidineShipmentByTracking(auth(credentials), tracking, options),

    previewOperation: (credentials, type, target) => previewYalidineOperation(auth(credentials), type, target),
    buildOperation:   (credentials, type, input) => buildYalidineOperation(auth(credentials), type, input),
    createOperation:  (credentials, _type, request) => createYalidineOperation(auth(credentials), request),
    operationReference:    (request) => request.order_id,
    findExistingOperation: (credentials, type, { reference }) =>
      findExistingYalidineOperation(auth(credentials), type, reference),

    parcelPhase:       yalidineStatusPhase,
    fetchParcelStatus: (credentials, tracking) => fetchYalidineParcelStatus(auth(credentials), tracking),
    // Pas de webhook déclarable : suivi par GET /histories (lib/delivery/parcel-polling.ts).
    fetchParcelHistory: (credentials, tracking, options) => fetchYalidineParcelHistory(auth(credentials), tracking, options),
    // Colis retour d'échange introuvable à la création : recherché à chaque rafraîchissement.
    findExchangeReturnParcel: (credentials, tracking, options) =>
      findYalidineExchangeReturnParcel(auth(credentials), tracking, options),
    // Bureau choisi par le marchand, indiqué au client dans sa notification.
    fetchPickupDesk: (credentials, tracking, options) => fetchYalidinePickupDesk(auth(credentials), tracking, options),
  }
}

export const yalidineAdapter = createYalidineFamilyAdapter({
  provider:    'YALIDINE',
  displayName: DELIVERY_PROVIDERS.YALIDINE.label,
  baseUrl:     YALIDINE_API.baseUrl,
})
