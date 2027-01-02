// lib/delivery/adapters.ts — Flowmerce
//
// Un adaptateur par valeur de l'enum `DeliveryProvider` : TypeScript refuse
// une valeur d'enum sans adaptateur. Seul point d'entrée du code métier vers
// les transporteurs. Serveur uniquement.

import type { DeliveryProvider } from '@prisma/client'
import type { DeliveryProviderAdapter } from './types'
import { ecomDeliveryAdapter } from './ecom-delivery/adapter'
import { ecotrackAdapter } from './ecotrack/adapter'
import { guepexAdapter } from './guepex/adapter'
import { maystroAdapter } from './maystro/adapter'
import { mdmAdapter } from './mdm/adapter'
import { noestAdapter } from './noest/adapter'
import { yalidineAdapter } from './yalidine/adapter'
import { zimouAdapter } from './zimou/adapter'
import { zrExpressAdapter } from './zr-express/adapter'

// `unknown` : chaque adaptateur valide lui-même la forme de ses identifiants
// (credentialsSchema) avant de les utiliser, et seule sa propre
// `buildOperation` produit la demande que reçoit sa `createOperation`.
export const DELIVERY_ADAPTERS: { [P in DeliveryProvider]: DeliveryProviderAdapter<unknown> } = {
  ZR_EXPRESS: zrExpressAdapter as DeliveryProviderAdapter<unknown>,
  YALIDINE:   yalidineAdapter as DeliveryProviderAdapter<unknown>,
  // Même adaptateur que Yalidine (createYalidineFamilyAdapter), URL Guepex.
  GUEPEX:     guepexAdapter as DeliveryProviderAdapter<unknown>,
  ZIMOU:      zimouAdapter as DeliveryProviderAdapter<unknown>,
  // Un seul adaptateur pour toutes les sociétés Ecotrack ; l'hôte vient de la
  // société choisie par le marchand (lib/delivery/ecotrack/companies.ts).
  ECOTRACK:   ecotrackAdapter as DeliveryProviderAdapter<unknown>,
  // API propre : NOEST n'est pas une société Ecotrack.
  NOEST:      noestAdapter as DeliveryProviderAdapter<unknown>,
  // API propre : ni Ecotrack, ni NOEST.
  MDM:        mdmAdapter as DeliveryProviderAdapter<unknown>,
  // API propre : en-têtes X-API-Key et X-API-Token.
  ECOM_DELIVERY: ecomDeliveryAdapter as DeliveryProviderAdapter<unknown>,
  // API propre : en-tête X-API-KEY, clé valable 90 jours.
  MAYSTRO:    maystroAdapter as DeliveryProviderAdapter<unknown>,
}
