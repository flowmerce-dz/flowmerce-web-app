// lib/delivery/yalidine/adapter.ts — Flowmerce
//
// Bouchon : Yalidine figure dans l'enum `DeliveryProvider` (schéma prêt),
// mais son intégration n'est pas encore écrite. Toutes les capacités sont à
// false : aucune vérification de colis, aucune opération proposée, pas de
// webhook. La connexion est refusée, et le catalogue le masque
// (`available: false`, lib/delivery/providers). Serveur uniquement.

import { z } from 'zod'
import { OperationInputError } from '@/lib/delivery/errors'
import type { DeliveryProviderAdapter } from '@/lib/delivery/types'

const UNAVAILABLE = 'Yalidine sera bientôt disponible.'

const unsupported = async (): Promise<never> => {
  throw new OperationInputError('Cette opération n’est pas disponible chez Yalidine.')
}

export const yalidineAdapter: DeliveryProviderAdapter<Record<string, never>> = {
  capabilities: {
    verifyShipment: false,
    exchange:       false,
    refund:         false,
    repairPickup:   false,
    resend:         false,
    autoWebhook:    false,
    polling:        false,
  },

  credentialsSchema: z.object({}).strip() as unknown as z.ZodType<Record<string, never>>,

  async verify() {
    return { ok: false, reason: 'unavailable', message: UNAVAILABLE }
  },

  display: () => [],

  messages: {
    credentialsUnreadable: 'Les identifiants Yalidine enregistrés ne peuvent plus être lus. Reconnectez Yalidine.',
  },
  errorMessage: (err) => (err instanceof OperationInputError ? err.message : 'Une erreur est survenue. Réessayez.'),

  async findOriginalShipment() {
    return { status: 'error', code: 'internal', parcel: null }
  },

  previewOperation: unsupported,
  buildOperation:   unsupported,
  createOperation:  unsupported,

  // Aucun colis Yalidine n'est suivi pour l'instant.
  parcelPhase: (rawStatus) => (rawStatus ? 'UNKNOWN' : 'CREATED'),
}
