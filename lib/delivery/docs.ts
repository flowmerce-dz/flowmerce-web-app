// lib/delivery/docs.ts — Flowmerce
//
// Documentation interne des API et webhooks des transporteurs intégrés,
// affichée dans l'admin (/admin/livraison). Les documents sont les fichiers
// Markdown de docs/livraison/ ; ce registre dit lesquels existent, à quel
// transporteur ils se rapportent, et résume l'accès à chaque API.
//
// Le slug d'un document est la SEULE entrée acceptée par la page de lecture :
// aucun chemin n'est construit à partir de l'URL.
//
// Ajouter un document : le fichier dans docs/livraison/, une entrée dans
// DELIVERY_DOCS, son slug dans le transporteur concerné. Le fichier est
// embarqué au build par `outputFileTracingIncludes` (next.config.ts).

import type { DeliveryProvider } from '@/lib/delivery/providers'

export interface DeliveryDoc {
  file:  string
  /** Libellé court dans la liste (le titre complet vient du document). */
  label: string
}

export const DELIVERY_DOCS = {
  'zr-express-api':   { file: 'zr-express-api.md',   label: 'API et webhooks' },
  'yalidine-api':     { file: 'yalidine-api.md',     label: 'API et webhooks' },
  'rapport-yalidine': { file: 'rapport-yalidine.md', label: 'Rapport d’intégration' },
  'zimou-api':        { file: 'zimou-api.md',        label: 'API et webhooks' },
  'ecotrack-api':     { file: 'ecotrack-api.md',     label: 'API (pas de webhook)' },
  'noest-api':        { file: 'noest-api.md',        label: 'API (pas de webhook)' },
  'mdm-api':          { file: 'mdm-api.md',          label: 'API (pas de webhook)' },
  'ecom-delivery-api': { file: 'ecom-delivery-api.md', label: 'API et webhooks' },
  'maystro-api':      { file: 'maystro-api.md',      label: 'API et webhooks' },
} as const satisfies Record<string, DeliveryDoc>

export type DeliveryDocSlug = keyof typeof DELIVERY_DOCS

export function isDeliveryDocSlug(value: string): value is DeliveryDocSlug {
  return Object.prototype.hasOwnProperty.call(DELIVERY_DOCS, value)
}

export interface CarrierApiSummary {
  baseUrl:  string
  auth:     string
  /** Comment Flowmerce suit les colis de ce transporteur. */
  tracking: 'webhook' | 'polling'
  /** Précision sur les webhooks du transporteur. */
  webhooks: string
  docs:     DeliveryDocSlug[]
}

/** Résumé par transporteur, tiré des clients de lib/delivery et des documents. */
export const CARRIER_API_SUMMARIES = {
  ZR_EXPRESS: {
    baseUrl:  'https://api.zrexpress.app/api/v1',
    auth:     'X-Api-Key + X-Tenant',
    tracking: 'webhook',
    webhooks: 'Svix, déclarés par Flowmerce via l’API',
    docs:     ['zr-express-api'],
  },
  YALIDINE: {
    baseUrl:  'https://api.yalidine.app/v1/',
    auth:     'X-API-ID + X-API-TOKEN',
    tracking: 'polling',
    webhooks: 'Documentés, non déclarables par l’API',
    docs:     ['yalidine-api', 'rapport-yalidine'],
  },
  GUEPEX: {
    baseUrl:  'https://api.guepex.app/v1/',
    auth:     'X-API-ID + X-API-TOKEN',
    tracking: 'polling',
    webhooks: 'Même API que Yalidine',
    docs:     ['yalidine-api'],
  },
  ZIMOU: {
    baseUrl:  'https://zimou.express/api/v3/',
    auth:     'Authorization: Bearer',
    tracking: 'polling',
    webhooks: 'Configurés dans le dashboard Zimou seulement',
    docs:     ['zimou-api'],
  },
  ECOTRACK: {
    baseUrl:  'https://<hôte de la société>/api/v1/',
    auth:     'Authorization: Bearer',
    tracking: 'polling',
    webhooks: 'Aucun',
    docs:     ['ecotrack-api'],
  },
  NOEST: {
    baseUrl:  'https://app.noest-dz.com/api/public/',
    auth:     'Authorization: Bearer + user_guid',
    tracking: 'polling',
    webhooks: 'Aucun',
    docs:     ['noest-api'],
  },
  MDM: {
    baseUrl:  'https://api.mdm.express',
    auth:     'x-api-key + ID de boutique (STR-…)',
    tracking: 'polling',
    webhooks: 'Aucun utilisé',
    docs:     ['mdm-api'],
  },
  ECOM_DELIVERY: {
    baseUrl:  'https://ecom-dz.com/api_v2/',
    auth:     'X-API-Key + X-API-Token',
    tracking: 'polling',
    webhooks: 'Un seul par compte, non utilisé (il remplacerait celui du marchand)',
    docs:     ['ecom-delivery-api'],
  },
  MAYSTRO: {
    baseUrl:  'https://orders-management.maystro-delivery.com/api/',
    auth:     'X-API-KEY (valable 90 jours)',
    tracking: 'polling',
    webhooks: 'Documentés, non signés : non utilisés',
    docs:     ['maystro-api'],
  },
} as const satisfies Record<DeliveryProvider, CarrierApiSummary>
