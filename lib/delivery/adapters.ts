// lib/delivery/adapters.ts — Flowmerce
//
// Un adaptateur par valeur de l'enum `DeliveryProvider` : TypeScript refuse
// une valeur d'enum sans adaptateur. Serveur uniquement.

import type { DeliveryProvider } from '@prisma/client'
import type { DeliveryProviderAdapter } from './types'
import { zrExpressAdapter } from './zr-express/adapter'

// `unknown` : chaque adaptateur valide lui-même la forme de ses identifiants
// (credentialsSchema) avant de les utiliser.
export const DELIVERY_ADAPTERS: { [P in DeliveryProvider]: DeliveryProviderAdapter<unknown> } = {
  ZR_EXPRESS: zrExpressAdapter as DeliveryProviderAdapter<unknown>,
}
