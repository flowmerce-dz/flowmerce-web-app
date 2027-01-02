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
//
// Plateforme partagée par plusieurs sociétés (Ecotrack) : UNE valeur d'enum,
// un seul adaptateur paramétré par la société que le marchand choisit dans une
// liste (lib/delivery/ecotrack/companies.ts) ; la clé de la société est
// enregistrée dans `DeliveryIntegration.carrierKey`. Le nom affiché est celui
// de la société (`deliveryCarrierLabel`), jamais celui de la plateforme.

import type { DeliveryProvider } from '@prisma/client'
import { ecotrackCompany } from './ecotrack/companies'

export interface DeliveryProviderInfo {
  label:       string
  description: string
  /**
   * false : transporteur pas encore prêt ou mis de côté. Connexion refusée et
   * ligne masquée, sauf au marchand déjà connecté, qui peut encore se
   * déconnecter. Ses réclamations et ses colis restent suivis.
   */
  available:   boolean
  /**
   * Logo du transporteur (public/logos/carriers). `bleed` : le logo a son
   * propre fond carré et remplit la vignette, sans marge ni bordure.
   * `tight` : l'image a déjà ses propres marges transparentes, marge réduite.
   * Absent (fichier non fourni) : vignette neutre (components/delivery/CarrierLogo).
   */
  logo?:       { src: string; bleed?: boolean; tight?: boolean }
}

export const DELIVERY_PROVIDERS = {
  ZR_EXPRESS: {
    label:       'ZR Express',
    description: 'Société de livraison en Algérie. Connexion par jeton API (secretKey + tenantId).',
    available:   true,
    logo:        { src: '/logos/carriers/zr-express.svg', bleed: true },
  },
  YALIDINE: {
    label:       'Yalidine',
    description: 'Société de livraison en Algérie. Connexion par API ID et API token.',
    available:   true,
    logo:        { src: '/logos/carriers/yalidine.png' },
  },
  GUEPEX: {
    label:       'Guepex',
    description: 'Société de livraison en Algérie. Connexion par API ID et API token.',
    available:   true,
    logo:        { src: '/logos/carriers/guepex.png', tight: true },
  },
  ZIMOU: {
    label:       'Zimou Express',
    description: 'Société de livraison en Algérie. Connexion par token API.',
    // Reporté : jamais testé avec un vrai colis livré.
    available:   false,
    logo:        { src: '/logos/carriers/zimou.png' },
  },
  ECOTRACK: {
    // Titre de la carte ; partout ailleurs, le nom de la société choisie.
    label:       'Livraison Ecotrack',
    description: 'Sociétés de livraison sur la plateforme Ecotrack (Anderson, DHD, WorldExpress…). Choisissez votre société, connexion par token API.',
    available:   true,
    logo:        { src: '/logos/carriers/ecotrack.png' },
  },
  NOEST: {
    label:       'NOEST Express',
    description: 'Société de livraison en Algérie. Connexion par API Token et User GUID.',
    available:   true,
    logo:        { src: '/logos/carriers/noest.png', bleed: true },
  },
  MDM: {
    label:       'MDM Express',
    description: 'Société de livraison en Algérie. Connexion par clé API et ID de boutique.',
    // Mis de côté le 31/12/2026 : gestionnaire pour e-commerçants plutôt que
    // société de livraison classique.
    available:   false,
    // Logo horizontal (marque + « EXPRESS ») : marges réduites pour qu'il reste lisible.
    logo:        { src: '/logos/carriers/mdm.svg', tight: true },
  },
  ECOM_DELIVERY: {
    label:       'E-com Delivery',
    description: 'Société de livraison en Algérie. Connexion par KEY et Token API.',
    available:   true,
    // Le logo fourni porte déjà ses marges transparentes.
    logo:        { src: '/logos/carriers/ecom-delivery.svg', tight: true },
  },
  MAYSTRO: {
    label:       'Maystro Delivery',
    description: 'Société de livraison en Algérie. Connexion par clé API.',
    available:   true,
    // Logo horizontal (marque + nom) : marges réduites pour qu'il reste lisible.
    logo:        { src: '/logos/carriers/maystro.svg', tight: true },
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

/**
 * Nom du transporteur affiché au marchand et à ses clients. Plateforme
 * partagée (Ecotrack) : nom de la société choisie (`carrierKey`), à défaut
 * celui du catalogue.
 */
export function deliveryCarrierLabel(provider: DeliveryProvider, carrierKey?: string | null): string {
  if (provider === 'ECOTRACK') {
    const company = ecotrackCompany(carrierKey)
    if (company) return company.name
  }
  return DELIVERY_PROVIDERS[provider].label
}

export type { DeliveryProvider }
