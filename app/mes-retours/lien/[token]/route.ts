// Bouton « Détails » de la notification WhatsApp de décision.
// Le lien n'expire pas et ne s'use pas : il ouvre une session de 10 minutes
// sur le numéro qui a reçu le message, puis redirige vers /mes-retours —
// une adresse sans jeton (historique du navigateur, référent, journaux).

import { NextResponse, type NextRequest } from 'next/server'
import { log } from '@/lib/logger'
import { openHistoryLink } from '@/lib/customer-history'
import { CUSTOMER_SESSION_COOKIE, clientIpFrom, customerSessionCookieOptions } from '../../session-cookie'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }

function redirectTo(req: NextRequest, search = ''): NextResponse {
  const url = new URL(`/mes-retours${search}`, req.nextUrl.origin)
  return NextResponse.redirect(url, { status: 303, headers: NO_STORE })
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  try {
    const result = await openHistoryLink(token, clientIpFrom(req.headers))
    if (!result.ok) return redirectTo(req, result.code === 'rate_limited' ? '?lien=limite' : '?lien=invalide')

    const res = redirectTo(req)
    res.cookies.set(CUSTOMER_SESSION_COOKIE, result.sessionToken, customerSessionCookieOptions)
    return res
  } catch (err) {
    // Jamais le jeton dans le journal.
    log.error('customer_history.link_open_error', { err: err instanceof Error ? err.name : 'unknown' })
    return redirectTo(req, '?lien=invalide')
  }
}
