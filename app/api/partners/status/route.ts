// GET /api/partners/status : état de la liaison, de la plateforme et du vendeur.

import type { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { validatePartnerKey } from '@/lib/partners/auth'
import { getFreeUntil } from '@/lib/partners/free-until'
import { partnerError, partnerJson } from '@/lib/partners/http'

export async function GET(req: NextRequest) {
  const auth = await validatePartnerKey(req)
  if (!auth.ok) return auth.response
  const { apiKey, link, partner, vendor } = auth

  const allowed = await checkRateLimit(`partners:status:${apiKey.id}`, 120, 60_000)
  if (!allowed) {
    return partnerError(429, 'rate_limited', 'Trop de requêtes, réessayez plus tard', { 'Retry-After': '60' })
  }

  return partnerJson({
    partner: { status: partner.status },
    vendor: { id: vendor.id, status: vendor.status },
    link: { status: link.status, linked_at: link.linkedAt.toISOString() },
    free_until: getFreeUntil(),
  })
}
