// Blocage du tableau de bord tant que le marchand n'a pas accepté la version
// actuelle des conditions d'utilisation. Serveur uniquement.
//
// Ne concerne que les sessions : les appels par clé API ne passent pas ici et
// continuent de fonctionner. Un administrateur n'est jamais bloqué.
// Base indisponible : la lecture lève, l'accès est donc refusé.

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { NextResponse } from 'next/server'
import { safeLoginCallback } from '@/lib/login-callback-url'
import { mustAcceptTerms } from '@/lib/services/vendor-terms'
import { DASHBOARD_PATH_HEADER, TERMS_ACCEPT_PATH, TERMS_REQUIRED_CODE } from '@/lib/terms'

type SessionUser = { id: string; role?: string | null }

async function isBlocked(user: SessionUser): Promise<boolean> {
  return user.role !== 'ADMIN' && (await mustAcceptTerms(user.id))
}

/** Pages et actions : redirige vers l'écran d'acceptation, avec la page demandée. */
export async function requireTermsAccepted(user: SessionUser): Promise<void> {
  if (!(await isBlocked(user))) return
  const wanted = safeLoginCallback((await headers()).get(DASHBOARD_PATH_HEADER))
  redirect(wanted ? `${TERMS_ACCEPT_PATH}?suite=${encodeURIComponent(wanted)}` : TERMS_ACCEPT_PATH)
}

/** Routes du tableau de bord : réponse 403 à renvoyer, ou `null` si l'accès est permis. */
export async function termsRequiredResponse(user: SessionUser): Promise<NextResponse | null> {
  if (!(await isBlocked(user))) return null
  return NextResponse.json(
    { error: 'Acceptez les conditions d’utilisation pour continuer.', code: TERMS_REQUIRED_CODE },
    { status: 403 },
  )
}
