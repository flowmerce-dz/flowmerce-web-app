// POST /api/partners/token : la plateforme partenaire échange le code
// d'autorisation (+ vérificateur PKCE) contre la clé API du vendeur.

import type { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { log } from '@/lib/logger'
import { authenticatePartner, partnerLimitScope } from '@/lib/partners/auth'
import { clientIp, partnerError, partnerJson } from '@/lib/partners/http'
import { exchangeAuthCode, tokenBodySchema } from '@/lib/partners/token-exchange'

export async function POST(req: NextRequest) {
  const auth = await authenticatePartner(req)
  if (!auth.ok) return auth.response
  const { partner } = auth

  const allowed = await checkRateLimit(`partners:token:${partnerLimitScope(partner, req)}`, 30, 60_000)
  if (!allowed) {
    return partnerError(429, 'rate_limited', 'Trop de requêtes, réessayez plus tard', { 'Retry-After': '60' })
  }

  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return partnerError(400, 'invalid_request', 'Corps JSON invalide')
  }
  const parsed = tokenBodySchema.safeParse(raw)
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join('.') || 'corps'
    return partnerError(400, 'invalid_request', `Paramètre invalide : ${field}`)
  }

  let result
  try {
    result = await exchangeAuthCode(partner, parsed.data, clientIp(req))
  } catch (err) {
    log.error('partners.token.error', {
      partnerAppId: partner.id,
      err: err instanceof Error ? err.message : String(err),
    })
    return partnerError(503, 'service_unavailable', 'Service temporairement indisponible', { 'Retry-After': '30' })
  }

  if (!result.ok) {
    return partnerError(400, 'invalid_grant', 'Code d’autorisation invalide ou expiré')
  }
  return partnerJson({ access_key: result.accessKey, vendor: result.vendor, link_id: result.linkId })
}
