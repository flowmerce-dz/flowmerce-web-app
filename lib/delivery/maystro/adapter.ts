// lib/delivery/maystro/adapter.ts — Flowmerce
//
// Maystro Delivery dans le contrat commun des transporteurs
// (lib/delivery/types.ts). API propre (docs/livraison/maystro-api.md) : tout ce
// qui lui est propre vit dans ce dossier. Serveur uniquement.
//
// Identifiant (chiffré comme ceux des autres transporteurs) : `apiKey`, clé API
// du marchand (`ak_<n° de boutique>_…`), créée dans ses paramètres Maystro avec
// les permissions nécessaires. Elle expire 90 jours après sa création : Maystro
// répond alors 401 et l'intégration passe « à reconnecter ».
//
// Capacités : vérification par n° de suivi, sinon par n° de commande
// (`external_id`) ; échange, remboursement et renvoi après réparation ; suivi
// par interrogation, un appel par colis. Réparation étape 1 : étape manuelle
// (un remboursement Maystro rend toujours de l'argent au client, il ne
// convient pas à un produit à réparer).
//
// Pas de webhook déclaré (`autoWebhook: false`) : ceux de Maystro ne sont pas
// signés, rien ne prouverait qu'un événement vient de lui.

import { z } from 'zod'
import { maskSecret, type DeliveryProviderAdapter } from '@/lib/delivery/types'
import { MAYSTRO_CARRIER, MaystroError, maystroRequest, type MaystroAuth } from './client'
import {
  buildMaystroOperation,
  createMaystroOperation,
  findExistingMaystroOperation,
  maystroErrorMessage,
  previewMaystroOperation,
  searchMaystroCatalog,
  type MaystroOperationRequest,
} from './operations'
import {
  fetchMaystroParcelHistory,
  fetchMaystroParcelStatus,
  findMaystroOriginalShipment,
  findMaystroShipmentByTracking,
} from './shipments'
import { MAYSTRO_COLLECTED_OR_CANCELLED, maystroStatePhase } from './states'

const KEY_RE = /^ak_[A-Za-z0-9]+_[\x21-\x7E]+$/

/** Les messages ne citent jamais la valeur saisie. */
export const MaystroCredentialsSchema = z.object({
  apiKey: z.string({ required_error: 'Renseignez la clé API.' }).trim()
    .min(1, 'Renseignez la clé API.')
    .max(512, 'Valeur trop longue.')
    // Valeur d'un en-tête HTTP : ni espace, ni caractère de contrôle ou accentué.
    .regex(/^[\x21-\x7E]+$/, 'Valeur invalide : copiez-la sans espace.')
    // Ancien jeton de boutique : obsolète, bientôt supprimé par Maystro.
    .regex(KEY_RE, `Ce n’est pas une clé API : elle commence par « ak_ ». L’ancien jeton (token) de boutique n’est plus accepté : créez une clé API dans vos paramètres ${MAYSTRO_CARRIER}.`),
})

export type MaystroCredentials = z.infer<typeof MaystroCredentialsSchema>

const VERIFY_MESSAGES = {
  invalid_key:  `Clé API refusée par ${MAYSTRO_CARRIER} : vérifiez-la, ou créez-en une nouvelle si elle a plus de 90 jours.`,
  rate_limited: `Quota de requêtes ${MAYSTRO_CARRIER} atteint. Réessayez dans une minute.`,
  unreachable:  `${MAYSTRO_CARRIER} injoignable, réessayez.`,
  unexpected:   `Réponse inattendue de ${MAYSTRO_CARRIER}. Réessayez.`,
} as const

function verifyReason(err: unknown): keyof typeof VERIFY_MESSAGES {
  if (!(err instanceof MaystroError)) return 'unexpected'
  switch (err.code) {
    case 'unauthorized': return 'invalid_key'
    case 'rate_limited': return 'rate_limited'
    case 'timeout':
    case 'unreachable':  return 'unreachable'
    default:             return 'unexpected'
  }
}

const NO_ORDER = '00000000-0000-0000-0000-000000000000'

/**
 * Permissions de LECTURE nécessaires, avec l'appel qui prouve chacune. Un 404
 * (commande ou commune inconnue) prouve aussi la permission : seul un 403 dit
 * qu'elle manque. Celles de création (`order_create`, `exchange_create`,
 * `refund_create`) ne se vérifient pas sans créer : leur absence est annoncée à
 * la première création.
 */
const SCOPE_PROBES: ReadonlyArray<{ scope: string; path: string; query?: Record<string, string> }> = [
  { scope: 'order_list',           path: 'api/orders/', query: { page_size: '1' } },
  { scope: 'order_get',            path: `api/orders/${NO_ORDER}/` },
  { scope: 'order_history_get',    path: `api/orders/history-order/${NO_ORDER}/` },
  { scope: 'product_list',         path: 'api/stock/products/', query: { page_size: '1' } },
  { scope: 'wilaya_list',          path: 'api/base/wilayas/' },
  { scope: 'commune_list',         path: 'api/base/communes/', query: { wilaya: '16' } },
  { scope: 'pickup_point_list',    path: 'api/base/pickup-points/', query: { commune: '1', delivery_type: '2' } },
  { scope: 'delivery_options_get', path: 'api/base/delivery-options/', query: { commune: '1' } },
]

/** Permission manquante (403), ou null. Lève sur une clé refusée, un quota ou une panne. */
async function missingScope(auth: MaystroAuth, { scope, path, query }: (typeof SCOPE_PROBES)[number]): Promise<string | null> {
  try {
    await maystroRequest(path, auth, { query })
    return null
  } catch (err) {
    if (err instanceof MaystroError && err.permissionMissing) return scope
    if (err instanceof MaystroError && err.status === 404) return null
    throw err
  }
}

/** N° de boutique porté par la clé (`ak_<n°>_…`) : l'API ne donne pas le nom du compte. */
const accountName = (apiKey: string): string | null => {
  const store = /^ak_(\d{1,12})_/.exec(apiKey)?.[1]
  return store ? `Boutique n° ${store}` : null
}

const auth = (c: MaystroCredentials): MaystroAuth => ({ apiKey: c.apiKey })

export const maystroAdapter: DeliveryProviderAdapter<MaystroCredentials, MaystroOperationRequest> = {
  capabilities: {
    verifyShipment: true,
    exchange:       true,
    refund:         true,
    repairPickup:   false,
    resend:         true,
    autoWebhook:    false,
    polling:        true,
  },

  credentialsSchema: MaystroCredentialsSchema,

  // Produit à réparer : le marchand le fait revenir, puis confirme sa réception.
  manualSteps: { REPAIR_PICKUP: 'PRODUCT_RECEIVED' },
  // Échange : une seule commande suivie ; le marchand confirme le retour de l'ancien produit.
  parcelManualSteps:      { EXCHANGE: 'PRODUCT_RECEIVED' },
  exchangeReturnOptional: true,

  async verify(credentials) {
    try {
      // La première sonde seule d'abord : une clé refusée ne coûte qu'un appel.
      const [first, ...others] = SCOPE_PROBES
      const missing = [
        await missingScope(auth(credentials), first),
        ...await Promise.all(others.map((p) => missingScope(auth(credentials), p))),
      ].filter((s): s is string => s !== null)
      if (missing.length > 0) {
        return {
          ok:      false,
          reason:  'missing_scope',
          message: `Il manque des permissions à cette clé API : ${missing.join(', ')}. Créez une clé avec toutes les permissions demandées.`,
        }
      }
      return { ok: true, accountName: accountName(credentials.apiKey) }
    } catch (err) {
      const reason = verifyReason(err)
      return { ok: false, reason, message: VERIFY_MESSAGES[reason] }
    }
  },

  display({ apiKey }) {
    return [
      { label: 'Clé API',  value: maskSecret(apiKey) },
      { label: 'Validité', value: '90 jours après sa création' },
    ]
  },

  messages: {
    credentialsUnreadable: `Les identifiants ${MAYSTRO_CARRIER} enregistrés ne peuvent plus être lus. Reconnectez ${MAYSTRO_CARRIER}.`,
  },
  errorMessage: maystroErrorMessage,

  findOriginalShipment:   (credentials, orderId, options) => findMaystroOriginalShipment(auth(credentials), orderId, options),
  findShipmentByTracking: (credentials, tracking, options) => findMaystroShipmentByTracking(auth(credentials), tracking, options),

  previewOperation:   (credentials, type, target) => previewMaystroOperation(auth(credentials), type, target),
  buildOperation:     (credentials, type, input) => buildMaystroOperation(auth(credentials), type, input),
  createOperation:    (credentials, _type, request) => createMaystroOperation(auth(credentials), request),
  operationReference: (request) => request.body.external_id,
  findExistingOperation: (credentials, type, { reference, signal }) =>
    findExistingMaystroOperation(auth(credentials), type, reference, { signal }),
  searchCatalog:      (credentials, keyword) => searchMaystroCatalog(auth(credentials), keyword),

  parcelPhase:      (raw, role) => maystroStatePhase(raw, role),
  parcelStateLabel: (raw) => (raw === MAYSTRO_COLLECTED_OR_CANCELLED ? `${raw} : vérifiez dans ${MAYSTRO_CARRIER}` : null),

  fetchParcelStatus:  (credentials, id) => fetchMaystroParcelStatus(auth(credentials), id),
  fetchParcelHistory: (credentials, id, options) => fetchMaystroParcelHistory(auth(credentials), id, options),
}
