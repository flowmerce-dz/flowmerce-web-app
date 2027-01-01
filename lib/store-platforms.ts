// lib/store-platforms.ts — Flowmerce
//
// Plateformes de boutique qui ont une application Flowmerce : accueil public et
// documentation développeur. Données publiques, importables côté client.
// Les applications vivent dans leurs propres dépôts.

import type { DeliveryProviderInfo } from '@/lib/delivery/providers'

export interface StorePlatform {
  name: string
  /** Même format que les logos de transporteurs (components/delivery/CarrierLogo). */
  logo: NonNullable<DeliveryProviderInfo['logo']>
}

export const STORE_PLATFORMS: readonly StorePlatform[] = [
  { name: 'Shopify',     logo: { src: '/logos/platforms/shopify.png', tight: true } },
  { name: 'YouCan',      logo: { src: '/logos/platforms/logo-v2.png', bleed: true } },
  { name: 'WooCommerce', logo: { src: '/logos/platforms/WooCommerce-Logo.png', tight: true } },
]
