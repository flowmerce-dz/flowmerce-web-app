'use client'

import { Analytics, type BeforeSendEvent } from '@vercel/analytics/next'

/**
 * Vercel Web Analytics.
 *
 * Enveloppé dans un composant client pour une seule raison : `beforeSend` est
 * une fonction, donc impossible à passer depuis le layout racine, qui est un
 * composant serveur.
 *
 * Ce que la redaction protège — l'événement envoyé porte l'URL complète de la
 * page (cf. `BeforeSendEvent.url`), et certaines de nos routes en mettent trop :
 *
 *   · /return/<token>        le jeton vaut autorisation de déposer une
 *                            réclamation au nom d'un client. Il n'a rien à
 *                            faire dans un tableau de bord tiers, et l'URL
 *                            désigne à elle seule un client identifiable.
 *   · /mes-retours/lien/<jeton>  lien WhatsApp « Détails » : il ouvre
 *                            l'historique des retours d'un client.
 *   · /auth/nouveau-mot-de-passe/<jeton>  lien « mot de passe oublié » : il
 *                            permet de changer le mot de passe d'un compte.
 *   · /invite/<jeton>        lien d'invitation : il permet d'activer un compte
 *                            marchand et d'en choisir le mot de passe.
 *   · /dashboard/claims/<id> et /admin/clients/<id> — identifiants internes
 *                            de réclamation et de vendeur.
 *
 *   · /connect/*             la query porte un jeton de demande (`request`) ou
 *                            un ticket de connexion (`ticket`) : supprimée.
 *   · /auth/login            `callbackUrl` peut contenir ce même jeton : retiré.
 *   · /dashboard/*, /admin/* la recherche (`q`) peut être le nom, l'e-mail ou le
 *                            téléphone d'un client : retirée.
 *
 * On garde la forme de la route, qui est tout ce dont sert une statistique de
 * fréquentation, et on jette la partie variable.
 *
 * Analytics ne pose ni cookie ni identifiant persistant : rien à ajouter au
 * bandeau de consentement. Le script n'est chargé que sur un déploiement
 * Vercel ; en local le composant ne fait rien.
 */

const REDACTED: { pattern: RegExp; replacement: string }[] = [
  { pattern: /^\/return\/[^/]+/,                replacement: '/return/[token]' },
  { pattern: /^\/mes-retours\/lien\/[^/]+/,     replacement: '/mes-retours/lien/[token]' },
  { pattern: /^\/auth\/nouveau-mot-de-passe\/[^/]+/, replacement: '/auth/nouveau-mot-de-passe/[token]' },
  { pattern: /^\/invite\/[^/]+/,                replacement: '/invite/[token]' },
  { pattern: /^\/dashboard\/claims\/[^/]+/,     replacement: '/dashboard/claims/[claimId]' },
  { pattern: /^\/admin\/clients\/[^/]+/,        replacement: '/admin/clients/[vendorId]' },
]

export function redact(event: BeforeSendEvent): BeforeSendEvent {
  let url: URL
  try {
    url = new URL(event.url)
  } catch {
    // URL illisible : on préfère perdre l'événement que le laisser passer tel
    // quel sans avoir pu l'inspecter.
    return { ...event, url: '/' }
  }

  for (const { pattern, replacement } of REDACTED) {
    if (pattern.test(url.pathname)) {
      url.pathname = url.pathname.replace(pattern, replacement)
      break
    }
  }

  // Les pages /connect/* portent un jeton de demande ou un ticket à usage
  // unique dans la query : on la jette entièrement, hash compris.
  if (url.pathname.startsWith('/connect/')) {
    url.search = ''
    url.hash = ''
  }

  // La page de connexion reçoit en `callbackUrl` l'URL /connect/authorize?request=…
  // complète : on retire ce paramètre, les autres (ex. `registered`) restent.
  if (url.pathname === '/auth/login') {
    url.searchParams.delete('callbackUrl')
  }

  // `suite` : page du tableau de bord demandée, donc parfois un identifiant de réclamation.
  if (url.pathname === '/conditions/accepter') url.search = ''

  // Sur toutes les pages des deux espaces : une recherche ajoutée plus tard est couverte.
  if (/^\/(dashboard|admin)(\/|$)/.test(url.pathname)) {
    url.searchParams.delete('q')
  }

  return { ...event, url: url.toString() }
}

export function WebAnalytics() {
  return <Analytics beforeSend={redact} />
}
