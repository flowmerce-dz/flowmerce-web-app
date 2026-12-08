// En-têtes HTTP (design §9, « Tickets en URL ») : les pages /connect/*, l'espace
// partenaire et les API partenaires portent des tickets ou des jetons — jamais
// en cache, jamais en Referer. Next applique la dernière règle correspondante : ces règles
// viennent donc après la règle générale.

import { describe, expect, it } from 'vitest'
import nextConfig from '@/next.config'

const PARTNER_HEADERS = [
  { key: 'Cache-Control', value: 'no-store' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
]

describe('next.config headers()', () => {
  it('ajoute les règles partenaires après la règle générale, inchangée', async () => {
    const rules = await nextConfig.headers!()
    expect(rules.map((r) => r.source)).toEqual([
      '/:path*', '/(.*)', '/connect/:path*', '/espace-partenaire', '/espace-partenaire/:path*', '/api/partners/:path*',
    ])

    expect(rules[1].headers).toEqual([
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=()' },
      { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
    ])
    // /connect/*, espace partenaire (jeton d'invitation, secret affiché une
    // fois), API partenaires.
    for (const rule of rules.slice(2)) expect(rule.headers).toEqual(PARTNER_HEADERS)
  })
})
