// Cookie de la session de consultation client (/mes-retours). Jeton opaque
// `fmx_…` ; la session elle-même (contact, échéance) vit en base.

import { CUSTOMER_SESSION_TTL_MS } from '@/lib/customer-history'

export const CUSTOMER_SESSION_COOKIE = 'fm_customer_session'

export const customerSessionCookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure:   process.env.NODE_ENV === 'production',
  // Envoyé uniquement aux pages de l'historique client.
  path:     '/mes-retours',
  maxAge:   Math.floor(CUSTOMER_SESSION_TTL_MS / 1000),
}

/** Première IP de x-forwarded-for, sinon x-real-ip. */
export function clientIpFrom(h: Headers): string | null {
  const forwarded = h.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || h.get('x-real-ip')?.trim() || null
}
