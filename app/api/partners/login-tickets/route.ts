// POST /api/partners/login-tickets : la plateforme partenaire demande, avec la
// clé API du vendeur, un lien d'ouverture de Flowmerce valable 60 s.

import type { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { log } from '@/lib/logger'
import { validatePartnerKey } from '@/lib/partners/auth'
import { clientIp, partnerError, partnerJson } from '@/lib/partners/http'
import { createLoginTicket } from '@/lib/partners/login-tickets'

export async function POST(req: NextRequest) {
  const auth = await validatePartnerKey(req)
  if (!auth.ok) return auth.response
  const { apiKey, link } = auth

  const allowed = await checkRateLimit(`partners:login-tickets:${apiKey.id}`, 30, 60_000)
  if (!allowed) {
    return partnerError(429, 'rate_limited', 'Trop de requêtes, réessayez plus tard', { 'Retry-After': '60' })
  }

  let result
  try {
    result = await createLoginTicket({ apiKey, link }, clientIp(req))
  } catch (err) {
    log.error('partners.login_ticket.error', {
      linkId: link.id,
      err: err instanceof Error ? err.message : String(err),
    })
    return partnerError(503, 'service_unavailable', 'Service temporairement indisponible', { 'Retry-After': '30' })
  }

  return partnerJson({ url: result.url, expires_in: result.expiresIn }, 201)
}
