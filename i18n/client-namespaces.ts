// Catalogues transmis au navigateur (NextIntlClientProvider du layout racine).
//
// Seuls les namespaces lus par des composants exécutés côté navigateur y
// figurent : les textes des pages rendues uniquement côté serveur (accueil,
// détail et liste des réclamations, tableau de bord…) n'alourdissent pas
// chaque page. __tests__/i18n/client-namespaces.test.ts vérifie qu'aucun
// composant client n'utilise un namespace absent de cette liste.

import type { Messages } from '@/messages'

export const CLIENT_NAMESPACES = [
  'apiKeys',
  'auth',
  'claimActions',
  'contact',
  'customers',
  'domain',
  'language',
  'productAnalytics',
  'returnPolicy',
  'returnPortal',
  'shell',
  'site',
  'ui',
  'vendorDocs',
  'waitlist',
] as const satisfies readonly (keyof Messages)[]

export function pickClientMessages(messages: Messages): Partial<Messages> {
  return Object.fromEntries(
    CLIENT_NAMESPACES.filter((ns) => ns in messages).map((ns) => [ns, messages[ns]]),
  ) as Partial<Messages>
}
