// lib/delivery/types.ts — Flowmerce
//
// Contrat qu'implémente chaque transporteur côté serveur (lib/delivery/adapters.ts).

import type { z } from 'zod'

/** Ligne affichée au marchand une fois connecté. Jamais un secret en clair. */
export interface DeliveryDisplayField {
  label: string
  value: string
}

export type DeliveryVerifyResult =
  | { ok: true; accountName: string | null }
  /** `reason` : code court pour les journaux ; `message` : texte affiché au marchand. */
  | { ok: false; reason: string; message: string }

export interface DeliveryProviderAdapter<C> {
  /** Validation du formulaire. Les messages d'erreur ne citent jamais la valeur saisie. */
  credentialsSchema: z.ZodType<C>
  /** Vérification auprès du transporteur. Ne lève jamais. */
  verify(credentials: C): Promise<DeliveryVerifyResult>
  /** Champs affichés une fois connecté ; les secrets y sont masqués. */
  display(credentials: C): DeliveryDisplayField[]
}

/** Masque un secret : seuls ses 4 derniers caractères restent visibles. */
export function maskSecret(secret: string): string {
  const tail = secret.length > 8 ? secret.slice(-4) : ''
  return `••••••••${tail}`
}
