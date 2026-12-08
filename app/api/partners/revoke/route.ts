// POST /api/partners/revoke : la plateforme partenaire révoque sa propre liaison.
// Le lien est déterminé par la clé API ; aucun identifiant n'est lu dans la requête.

import type { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { log } from '@/lib/logger'
import { validatePartnerKey } from '@/lib/partners/auth'
import { clientIp, partnerError, partnerJson } from '@/lib/partners/http'
import { revokeLink } from '@/lib/partners/links'

export async function POST(req: NextRequest) {
  const auth = await validatePartnerKey(req)
  if (!auth.ok) return auth.response
  const { apiKey, link, partner } = auth

  const allowed = await checkRateLimit(`partners:revoke:${apiKey.id}`, 10, 60_000)
  if (!allowed) {
    return partnerError(429, 'rate_limited', 'Trop de requêtes, réessayez plus tard', { 'Retry-After': '60' })
  }

  try {
    await revokeLink(link.id, { type: 'PARTNER', id: partner.id }, clientIp(req))
  } catch (err) {
    log.error('partners.revoke.error', {
      linkId: link.id,
      err: err instanceof Error ? err.message : String(err),
    })
    return partnerError(503, 'service_unavailable', 'Service temporairement indisponible', { 'Retry-After': '30' })
  }

  return partnerJson({ revoked: true })
}
