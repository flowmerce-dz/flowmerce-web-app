// lib/delivery/providers.ts — Flowmerce
//
// Catalogue des sociétés de livraison : données publiques (nom, description),
// importables côté client comme côté serveur. Aucun secret, aucun import
// serveur : seul le TYPE de l'enum Prisma est utilisé, effacé à la compilation.
//
// Ajouter un transporteur :
//   1. une valeur dans l'enum `DeliveryProvider` (prisma/schema.prisma) + migration ;
//   2. son entrée ici (TypeScript l'exige via `satisfies`) ;
//   3. son client et son adaptateur dans lib/delivery/<transporteur>/, déclaré
//      dans lib/delivery/adapters.ts. L'adaptateur implémente le contrat de
//      lib/delivery/types.ts et déclare ses `capabilities` : une opération
//      non prise en charge n'est jamais proposée au marchand ;
//   4. son formulaire dans components/delivery/forms.tsx.

import type { DeliveryProvider } from '@prisma/client'

export interface DeliveryProviderInfo {
  label:       string
  description: string
}

export const DELIVERY_PROVIDERS = {
  ZR_EXPRESS: {
    label:       'ZR Express',
    description: 'Société de livraison en Algérie. Connexion par jeton API (secretKey + tenantId).',
  },
} as const satisfies Record<DeliveryProvider, DeliveryProviderInfo>

export const DELIVERY_PROVIDER_KEYS = Object.keys(DELIVERY_PROVIDERS) as DeliveryProvider[]

export function isDeliveryProvider(value: unknown): value is DeliveryProvider {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DELIVERY_PROVIDERS, value)
}

export type { DeliveryProvider }
