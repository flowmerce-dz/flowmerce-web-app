// lib/delivery/ecotrack/adapter.ts — Flowmerce
//
// Plateforme Ecotrack dans le contrat commun des transporteurs
// (lib/delivery/types.ts). Tout ce qui est propre à cette API vit dans ce
// dossier (docs/livraison/ecotrack-api.md). Serveur uniquement.
//
// Plusieurs sociétés de livraison (Anderson, DHD, WorldExpress…) exposent la
// MÊME API Ecotrack, chacune sur son hôte. Un seul adaptateur, une seule
// valeur d'enum (ECOTRACK) : `createEcotrackAdapter` le paramètre par la
// liste des sociétés (companies.ts). Le marchand choisit sa société dans
// cette liste ; l'hôte appelé est TOUJOURS celui de la liste pour la clé
// enregistrée, jamais une valeur saisie (le schéma n'accepte ni URL ni hôte).
//
// Identifiants (chiffrés comme ceux des autres transporteurs) :
//   · `company`      clé de la société, choisie dans la liste ;
//   · `apiToken`     token API (dashboard › Configuration API › « Voir Token ») ;
//   · `selfValidate` réglage « Je valide moi-même dans Ecotrack » (désactivé
//                    par défaut) : Flowmerce n'appelle pas valid/order.
// La clé de la société est aussi enregistrée en clair
// (`DeliveryIntegration.carrierKey`) pour afficher son nom partout.
//
// Capacités : vérification du colis d'origine (n° de suivi, sinon parcours
// de get/orders), échange (type 2), remboursement (PICKUP + étape manuelle
// « Remboursement effectué »), réparation (PICKUP puis livraison), suivi par
// interrogation par lots de 100 (get/trackings/info). Pas de webhook (non
// documenté).

import { z } from 'zod'
import type { DeliveryProviderAdapter } from '@/lib/delivery/types'
import { maskSecret } from '@/lib/delivery/types'
import { DeliveryProviderError, OperationInputError, type DeliveryErrorCode } from '@/lib/delivery/errors'
import { verifyEcotrackToken, ECOTRACK_TRACKINGS_BATCH, EcotrackError, type EcotrackAuth } from './client'
import {
  ecotrackCompany,
  isSelectableEcotrackCompany,
  ECOTRACK_COMPANIES,
  type EcotrackCompany,
} from './companies'
import {
  buildEcotrackOperation,
  createEcotrackOperation,
  ecotrackErrorMessage,
  findExistingEcotrackOperation,
  previewEcotrackOperation,
  type EcotrackOperationRequest,
} from './operations'
import {
  fetchEcotrackParcelHistories,
  fetchEcotrackParcelHistory,
  fetchEcotrackParcelStatus,
  findEcotrackOriginalShipment,
  findEcotrackShipmentByTracking,
} from './shipments'
import { ecotrackStatusPhase, ECOTRACK_PENDING_VALIDATION_STATUS, normalizeEcotrackState } from './states'

/** Nom générique, quand la société n'est pas connue (identifiants illisibles). */
const PLATFORM = 'Ecotrack'

/** Case à cocher : présente (« on », « 1 », « true ») = cochée ; absente = non. */
const checkbox = z.preprocess(
  (v) => v === true || v === 1 || (typeof v === 'string' && ['on', '1', 'true'].includes(v.trim().toLowerCase())),
  z.boolean(),
)

export const EcotrackCredentialsSchema = z.object({
  company:      z.string({ required_error: 'Choisissez votre société de livraison.' })
    .trim()
    .refine((v): boolean => isSelectableEcotrackCompany(v), 'Choisissez votre société de livraison dans la liste.'),
  apiToken:     z.string({ required_error: 'Renseignez le token API.' }).trim()
    .min(1, 'Renseignez le token API.').max(2048, 'Token API trop long.'),
  selfValidate: checkbox,
})

export type EcotrackCredentials = z.infer<typeof EcotrackCredentialsSchema>

export const ECOTRACK_PENDING_VALIDATION_LABEL = 'À valider dans Ecotrack'

export interface EcotrackAdapterOptions {
  /** Sociétés reconnues (par défaut : companies.ts). */
  companies?: readonly EcotrackCompany[]
}

/**
 * Accès d'une intégration : société résolue par sa clé dans la liste, donc
 * hôte de la liste. Clé inconnue : erreur, aucun appel.
 */
export function ecotrackAuthOf(
  { company, apiToken }: Pick<EcotrackCredentials, 'company' | 'apiToken'>,
  companies: readonly EcotrackCompany[] = ECOTRACK_COMPANIES,
): EcotrackAuth {
  const found = companies.find((c) => c.key === company)
  if (!found) throw new EcotrackError('unexpected', PLATFORM)
  return { company: found, apiToken }
}

/** Adaptateur Ecotrack, paramétré par la liste des sociétés (fabrique). */
export function createEcotrackAdapter(
  options: EcotrackAdapterOptions = {},
): DeliveryProviderAdapter<EcotrackCredentials, EcotrackOperationRequest> {
  const companies = options.companies ?? ECOTRACK_COMPANIES
  const auth = (c: EcotrackCredentials) => ecotrackAuthOf(c, companies)
  const nameOf = (c: Pick<EcotrackCredentials, 'company'>) =>
    companies.find((x) => x.key === c.company)?.name ?? PLATFORM

  return {
    capabilities: {
      verifyShipment: true,
      exchange:       true,
      // PICKUP (sens à confirmer) + remboursement fait par le marchand.
      refund:         true,
      repairPickup:   true,
      resend:         true,
      autoWebhook:    false,
      polling:        true,
    },

    // Entrée plus large que la sortie (case à cocher : « on » ou absente) ;
    // la sortie, seule utilisée, est bien `EcotrackCredentials`.
    credentialsSchema: EcotrackCredentialsSchema as unknown as z.ZodType<EcotrackCredentials>,
    carrierKey: (c) => c.company,

    // Le livreur récupère le produit ; l'argent est rendu par le marchand.
    parcelManualSteps: { REFUND: 'REFUND_PAID' },
    // Échange = une seule commande `type` 2 : pas de colis retour distinct.
    exchangeReturnOptional: true,

    async verify(credentials) {
      const carrier = nameOf(credentials)
      let res
      try {
        res = await verifyEcotrackToken(auth(credentials))
      } catch {
        res = { ok: false as const, reason: 'unexpected' as const }
      }
      if (res.ok) return res
      const messages = {
        invalid_key:  `Token API refusé par ${carrier}. Vérifiez la société choisie et le token.`,
        not_allowed:  `Ce token n’a pas accès à l’API ${carrier} (« API STANDARD » non activée ?).`,
        // Adresse fausse ou changée dans notre liste : réessayer ne sert à rien.
        api_not_found: `L’API ${carrier} est introuvable à l’adresse connue de Flowmerce. Contactez le support Flowmerce.`,
        unreachable:  `${carrier} injoignable, réessayez`,
        rate_limited: `Quota de requêtes ${carrier} atteint. Réessayez dans une minute.`,
        unexpected:   `Réponse inattendue de ${carrier}. Réessayez.`,
      } as const
      return { ok: false, reason: res.reason, message: messages[res.reason] }
    },

    display(credentials) {
      const company = ecotrackCompany(credentials.company)
      return [
        { label: 'Société',    value: company ? `${company.name} (${company.host})` : credentials.company },
        { label: 'Token API',  value: maskSecret(credentials.apiToken) },
        { label: 'Validation', value: credentials.selfValidate ? 'Par vous, dans Ecotrack' : 'Automatique par Flowmerce' },
      ]
    },

    messages: {
      credentialsUnreadable: `Le token de votre société de livraison (${PLATFORM}) ne peut plus être lu. Reconnectez-la dans Intégration livraison.`,
    },
    errorMessage: (err, phase) => ecotrackErrorMessage(err, phase, PLATFORM),

    findOriginalShipment: async (credentials, orderId, opts) => {
      let a: EcotrackAuth
      try {
        a = auth(credentials)
      } catch {
        return { status: 'error', code: 'unexpected', parcel: null }
      }
      return findEcotrackOriginalShipment(a, orderId, opts)
    },
    // Portail de retour sans compte : get/orders?tracking=.
    findShipmentByTracking: async (credentials, tracking, opts) => {
      let a: EcotrackAuth
      try {
        a = auth(credentials)
      } catch {
        return { status: 'error', code: 'unexpected' }
      }
      return findEcotrackShipmentByTracking(a, tracking, opts)
    },

    previewOperation: (credentials, type, target) => previewEcotrackOperation(auth(credentials), type, target),
    buildOperation:   (credentials, type, input) => buildEcotrackOperation(auth(credentials), type, input, credentials.selfValidate),
    createOperation:  (credentials, _type, request) => createEcotrackOperation(auth(credentials), request),
    operationReference: (request) => request.order.reference,
    findExistingOperation: async (credentials, type, { reference, since, signal }) => {
      const result = await findExistingEcotrackOperation(auth(credentials), type, reference, { since, signal })
      switch (result.status) {
        case 'found':
          return result.operation
        case 'notFound':
          return null
        case 'incomplete':
          // Recherche tronquée : on ne peut pas affirmer l'absence.
          // On lève une erreur 'search_incomplete' pour que le code métier
          // marque l'opération UNKNOWN au lieu de créer un doublon.
          throw new DeliveryProviderError(
            'search_incomplete' as const,
            'Recherche Ecotrack incomplète : impossible de confirmer l\'absence de l\'opération.',
            undefined,
            'search_truncated'
          )
        case 'multiple':
          throw new OperationInputError(
            `Plusieurs commandes portent déjà la référence ${reference} chez ${nameOf(credentials)}. Vérifiez dans votre espace ${nameOf(credentials)}.`
          )
        case 'error':
          throw new EcotrackError(result.code as DeliveryErrorCode, nameOf(credentials))
      }
    },

    parcelPhase: ecotrackStatusPhase,
    parcelStateLabel: (raw) =>
      normalizeEcotrackState(raw) === ECOTRACK_PENDING_VALIDATION_STATUS ? ECOTRACK_PENDING_VALIDATION_LABEL : null,

    fetchParcelStatus:    (credentials, tracking) => fetchEcotrackParcelStatus(auth(credentials), tracking),
    fetchParcelHistory:   (credentials, tracking, opts) => fetchEcotrackParcelHistory(auth(credentials), tracking, opts),
    fetchParcelHistories: (credentials, trackings, opts) => fetchEcotrackParcelHistories(auth(credentials), trackings, opts),
    historyBatchSize:     ECOTRACK_TRACKINGS_BATCH,
  }
}

export const ecotrackAdapter = createEcotrackAdapter()
