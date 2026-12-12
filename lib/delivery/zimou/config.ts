// lib/delivery/zimou/config.ts — Flowmerce
//
// Réglages propres à Zimou Express, lus dans process.env à chaque appel
// (testables avec vi.stubEnv, sans dépendre du schéma strict de lib/env).
//
//   ZIMOU_EXCHANGE_ENABLED  « true » ou « 1 » : l'échange est proposé au
//                           marchand pour Zimou Express. Absent ou toute autre
//                           valeur : désactivé (défaut).
//
// Échange désactivé par défaut : l'API Zimou ne documente qu'un champ
// `returned_product` (« For exchange: product being returned. ») et aucun
// champ `is_exchange` (présent seulement dans le dashboard). Rien ne garantit
// qu'un colis créé avec ce seul champ soit traité comme un échange : à
// confirmer par test réel / support Zimou avant d'activer le réglage.

/** Échange Zimou proposé au marchand (réglage ZIMOU_EXCHANGE_ENABLED). */
export function zimouExchangeEnabled(): boolean {
  const raw = process.env.ZIMOU_EXCHANGE_ENABLED?.trim().toLowerCase()
  return raw === 'true' || raw === '1'
}
