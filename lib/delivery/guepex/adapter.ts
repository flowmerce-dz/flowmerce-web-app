// lib/delivery/guepex/adapter.ts — Flowmerce
//
// Guepex : même API que Yalidine (doc Guepex lue le 12/12/2026), seule l'URL
// de base change. En-têtes X-API-ID / X-API-TOKEN, quotas, endpoints, champs,
// statuts et webhooks (signature `X_YALIDINE_SIGNATURE`) sont identiques :
// toute la logique est celle de lib/delivery/yalidine/, instanciée ici avec
// l'URL et le nom de Guepex. Serveur uniquement.
//
// Seule différence documentée : un champ facultatif `economic` à la création
// d'un colis, volontairement non utilisé.

import { DELIVERY_PROVIDERS } from '@/lib/delivery/providers'
import { createYalidineFamilyAdapter } from '@/lib/delivery/yalidine/adapter'

export const GUEPEX_BASE_URL = 'https://api.guepex.app/v1/'

export const guepexAdapter = createYalidineFamilyAdapter({
  provider:    'GUEPEX',
  displayName: DELIVERY_PROVIDERS.GUEPEX.label,
  baseUrl:     GUEPEX_BASE_URL,
})
