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
//
// Un transporteur de la famille Yalidine (même API, autre URL de base, comme
// Guepex) n'a pas de client propre : son adaptateur est une instance de
// `createYalidineFamilyAdapter` (lib/delivery/yalidine/adapter.ts).

import type { DeliveryProvider } from '@prisma/client'

export interface DeliveryProviderInfo {
  label:       string
  description: string
  /** false : intégration pas encore prête, transporteur masqué et connexion refusée. */
  available:   boolean
}

export const DELIVERY_PROVIDERS = {
  ZR_EXPRESS: {
    label:       'ZR Express',
    description: 'Société de livraison en Algérie. Connexion par jeton API (secretKey + tenantId).',
    available:   true,
  },
  YALIDINE: {
    label:       'Yalidine',
    description: 'Société de livraison en Algérie. Connexion par API ID et API token.',
    available:   true,
  },
  GUEPEX: {
    label:       'Guepex',
    description: 'Société de livraison en Algérie. Connexion par API ID et API token.',
    available:   true,
  },
  ZIMOU: {
    label:       'Zimou Express',
    description: 'Société de livraison en Algérie. Connexion par token API.',
    available:   true,
  },
} as const satisfies Record<DeliveryProvider, DeliveryProviderInfo>

export const DELIVERY_PROVIDER_KEYS = Object.keys(DELIVERY_PROVIDERS) as DeliveryProvider[]

/** Transporteurs proposés au marchand (page Intégration livraison, connexion). */
export const AVAILABLE_DELIVERY_PROVIDER_KEYS = DELIVERY_PROVIDER_KEYS.filter((p) => DELIVERY_PROVIDERS[p].available)

export function isAvailableDeliveryProvider(value: unknown): value is DeliveryProvider {
  return isDeliveryProvider(value) && DELIVERY_PROVIDERS[value].available
}

export function isDeliveryProvider(value: unknown): value is DeliveryProvider {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DELIVERY_PROVIDERS, value)
}

export type { DeliveryProvider }
