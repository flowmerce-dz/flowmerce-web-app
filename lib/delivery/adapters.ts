// lib/delivery/adapters.ts — Flowmerce
//
// Un adaptateur par valeur de l'enum `DeliveryProvider` : TypeScript refuse
// une valeur d'enum sans adaptateur. Seul point d'entrée du code métier vers
// les transporteurs. Serveur uniquement.

import type { DeliveryProvider } from '@prisma/client'
import type { DeliveryProviderAdapter } from './types'
import { guepexAdapter } from './guepex/adapter'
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
}
