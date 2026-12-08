// GET /connect/entree?ticket=… : ouverture de Flowmerce depuis une plateforme
// partenaire. Le ticket (60 s, usage unique) est consommé par le fournisseur
// NextAuth « partner-ticket », qui pose la session puis redirige vers /dashboard.

import { NextResponse, type NextRequest } from 'next/server'
import { AuthError } from 'next-auth'
import { signIn } from '@/lib/auth'

// Le ticket est dans l'URL : ni cache, ni référent.
function errorRedirect(req: NextRequest): NextResponse {
  const res = NextResponse.redirect(new URL('/connect/erreur', req.url))
  res.headers.set('Cache-Control', 'no-store')
  res.headers.set('Referrer-Policy', 'no-referrer')
  return res
}

export async function GET(req: NextRequest) {
  const ticket = req.nextUrl.searchParams.get('ticket')
  if (!ticket) return errorRedirect(req)

  try {
    // En cas de succès, signIn lève la redirection de Next vers /dashboard.
    await signIn('partner-ticket', { ticket, redirectTo: '/dashboard' })
  } catch (err) {
    // Ticket inconnu, expiré, déjà utilisé ou révoqué : aucun détail exposé.
    if (err instanceof AuthError) return errorRedirect(req)
    throw err
  }
  return errorRedirect(req)
}
