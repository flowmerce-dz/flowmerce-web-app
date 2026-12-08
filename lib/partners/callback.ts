// Retour après connexion classique au milieu d'une demande d'autorisation
// partenaire (design §8, « Connexion »). Fonction pure, utilisable côté client
// (page de connexion) et côté serveur (loginAction, qui revalide).

// Seule forme acceptée : chemin exact, un unique paramètre `request` au format
// des demandes. Tout le reste (URL absolue, `//hôte`, autre chemin, paramètre
// en plus, encodage, traversée) est refusé.
const CONNECT_CALLBACK = /^\/connect\/authorize\?request=fmr_[A-Za-z0-9_-]{20,}$/

export function safeConnectCallback(raw: string | null): string | null {
  if (typeof raw !== 'string') return null
  return CONNECT_CALLBACK.test(raw) ? raw : null
}
