// Résultats d'une connexion DZBuild, passés à la page par `?dzbuild=<code>`.
// L'URL ne porte que ce code : le texte est choisi ici, jamais lu dans l'URL.

export const DZBUILD_PAGE = '/dashboard/integrations'

const OUTCOMES = {
  connected:      { tone: 'success', text: 'Votre boutique DZBuild est connectée.' },
  partial:        { tone: 'warning', text: 'Certaines boutiques sont connectées. Une autre est déjà liée à un autre compte Flowmerce : déconnectez-la d’abord de ce compte.' },
  partial_error:  { tone: 'warning', text: 'Certaines boutiques sont connectées, mais une autre n’a pas pu être enregistrée. Relancez la connexion.' },
  already_linked: { tone: 'error', text: 'Cette boutique est déjà liée à un autre compte Flowmerce. Déconnectez-la d’abord de ce compte.' },
  no_store:       { tone: 'error', text: 'DZBuild n’a renvoyé aucune boutique. Relancez la connexion et choisissez une boutique.' },
  denied:         { tone: 'error', text: 'Vous avez refusé l’accès sur DZBuild. Aucune boutique n’a été connectée.' },
  invalid_state:  { tone: 'error', text: 'Cette demande de connexion a expiré ou n’est pas valide. Relancez la connexion.' },
  wrong_vendor:   { tone: 'error', text: 'Cette connexion a été lancée depuis un autre compte Flowmerce. Relancez-la depuis ce compte.' },
  expired_code:   { tone: 'error', text: 'L’autorisation DZBuild a expiré. Relancez la connexion.' },
  unreachable:    { tone: 'error', text: 'DZBuild ne répond pas. Relancez la connexion dans quelques minutes.' },
  rate_limited:   { tone: 'error', text: 'Trop de tentatives de connexion. Réessayez dans 15 minutes.' },
  unavailable:    { tone: 'error', text: 'La connexion DZBuild n’est pas disponible pour le moment.' },
  failed:         { tone: 'error', text: 'La connexion à DZBuild n’a pas abouti. Relancez la connexion.' },
} as const satisfies Record<string, { tone: 'success' | 'warning' | 'error'; text: string }>

export type DzbuildOutcome = keyof typeof OUTCOMES
export type DzbuildMessage = { tone: 'success' | 'warning' | 'error'; text: string }

export function dzbuildMessage(code: unknown): DzbuildMessage | null {
  return typeof code === 'string' && Object.hasOwn(OUTCOMES, code) ? OUTCOMES[code as DzbuildOutcome] : null
}
