// POST /api/partners/connect-requests : une plateforme partenaire prépare
// une demande de connexion pour un vendeur (PKCE S256).

import type { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { log } from '@/lib/logger'
import { authenticatePartner, partnerLimitScope } from '@/lib/partners/auth'
import { clientIp, partnerError, partnerJson } from '@/lib/partners/http'
import { isRegisteredRedirectUri } from '@/lib/partners/redirect'
import { connectRequestBodySchema, createConnectRequest } from '@/lib/partners/connect-requests'
import { isPublicPlatform, parseStoreId } from '@/lib/partners/public-platform'

export async function POST(req: NextRequest) {
  const auth = await authenticatePartner(req)
  if (!auth.ok) return auth.response
  const { partner } = auth

  const allowed = await checkRateLimit(`partners:connect:${partnerLimitScope(partner, req)}`, 60, 60_000)
  if (!allowed) {
    return partnerError(429, 'rate_limited', 'Trop de requêtes, réessayez plus tard', { 'Retry-After': '60' })
  }

  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return partnerError(400, 'invalid_request', 'Corps JSON invalide')
  }
  const parsed = connectRequestBodySchema.safeParse(raw)
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join('.') || 'corps'
    return partnerError(400, 'invalid_request', `Paramètre invalide : ${field}`)
  }

  if (!isRegisteredRedirectUri(parsed.data.redirect_uri, partner.redirectUris)) {
    return partnerError(400, 'invalid_redirect_uri', "redirect_uri ne correspond à aucune adresse enregistrée")
  }
  // La page d'autorisation montre cette adresse au vendeur, et le code ne part que vers elle.
  if (isPublicPlatform(partner.redirectUris) && !parseStoreId(parsed.data.external_vendor_id)) {
    return partnerError(400, 'invalid_request', 'Paramètre invalide : external_vendor_id')
  }

  let result: Awaited<ReturnType<typeof createConnectRequest>>
  try {
    result = await createConnectRequest(partner, parsed.data, clientIp(req))
  } catch {
    // Identifiants seulement : ni jeton ni corps de la requête.
    log.error('partners.connect_request_error', { partnerAppId: partner.id })
    return partnerError(503, 'service_unavailable', 'Service temporairement indisponible', { 'Retry-After': '30' })
  }
  return partnerJson(
    { request_token: result.requestToken, authorize_url: result.authorizeUrl, expires_in: result.expiresIn },
    201,
  )
}
