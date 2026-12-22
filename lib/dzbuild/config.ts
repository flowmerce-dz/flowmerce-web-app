// lib/dzbuild/config.ts — Flowmerce
//
// Configuration OAuth de DZBuild. Serveur uniquement.

import { env } from '@/lib/env'

/** Lire et modifier le menu de la boutique, rien d'autre (ni commandes, ni clients). */
export const DZBUILD_SCOPES = ['store:read', 'store:write'] as const

/** Une connexion antérieure à ces scopes doit être refaite. */
export const canEditMenu = (scopes: readonly string[]) => DZBUILD_SCOPES.every((s) => scopes.includes(s))

export interface DzbuildConfig {
  clientId:     string
  clientSecret: string
  redirectUri:  string
}

/** Null si une variable manque, clé de chiffrement comprise : rien ne pourrait être enregistré. */
export function getDzbuildConfig(): DzbuildConfig | null {
  const clientId     = env.DZBUILD_CLIENT_ID
  const clientSecret = env.DZBUILD_CLIENT_SECRET
  const redirectUri  = env.DZBUILD_REDIRECT_URI
  if (!clientId || !clientSecret || !redirectUri || !env.INTEGRATION_ENCRYPTION_KEY) return null
  return { clientId, clientSecret, redirectUri }
}
