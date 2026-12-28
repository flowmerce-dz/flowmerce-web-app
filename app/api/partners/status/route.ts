// GET /api/partners/status : état de la liaison, de la plateforme et du vendeur.

import type { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { log } from '@/lib/logger'
import { validatePartnerKey } from '@/lib/partners/auth'
import { getFreeUntil } from '@/lib/partners/free-until'
import { partnerError, partnerJson } from '@/lib/partners/http'
import { ensureVendorPublicSlug } from '@/lib/services/public-slug'
import { publicReturnUrl } from '@/lib/services/public-return-url'
import { findPortalVendor } from '@/lib/services/public-return'

/**
 * Portail de retour sans compte du vendeur (`/r/<slug>`), à afficher par la
 * plateforme. `ready` : le portail accepte des demandes (compte approuvé et
 * transporteur actif). Une erreur donne null, jamais un échec du statut.
 */
async function returnPage(vendorId: string): Promise<{ url: string; ready: boolean } | null> {
  try {
    const slug = await ensureVendorPublicSlug(vendorId)
    if (!slug) return null
    const portal = await findPortalVendor(slug)
    return { url: publicReturnUrl(slug), ready: portal.status === 'open' }
  } catch (err) {
    log.error('partners-status.return_page_error', { err: err instanceof Error ? err.message : String(err) })
    return null
  }
}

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
    return_page: await returnPage(vendor.id),
  })
}
