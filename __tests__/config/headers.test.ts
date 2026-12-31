// En-têtes HTTP (design §9, « Tickets en URL ») : l'historique client
// (/mes-retours : jeton de lien WhatsApp dans l'URL, données personnelles dans la
// page), les pages /connect/*, l'espace partenaire et les API partenaires portent
// des tickets, des jetons ou des données privées — jamais en cache, jamais en
// Referer. Next applique la dernière règle correspondante : ces règles
// viennent donc après la règle générale.

import { describe, expect, it } from 'vitest'
import nextConfig from '@/next.config'

const PRIVATE_HEADERS = [
  { key: 'Cache-Control', value: 'no-store' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
]

describe('next.config headers()', () => {
  it('ajoute les règles de /mes-retours, du mot de passe oublié, des invitations puis des partenaires après la règle générale, inchangée', async () => {
    const rules = await nextConfig.headers!()
    expect(rules.map((r) => r.source)).toEqual([
      '/:path*', '/(.*)',
      '/mes-retours', '/mes-retours/:path*',
      '/auth/nouveau-mot-de-passe/:path*', '/invite/:path*',
      '/connect/:path*', '/api/partners/:path*',
    ])

    expect(rules[1].headers).toEqual([
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=()' },
      { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
    ])
    for (const rule of rules.slice(2)) expect(rule.headers).toEqual(PRIVATE_HEADERS)
  })

  it('ne journalise pas les requêtes du lien WhatsApp (jeton dans le chemin)', () => {
    const logging = nextConfig.logging
    const ignore = logging && typeof logging.incomingRequests === 'object' ? logging.incomingRequests.ignore : []
    expect(ignore?.some((re) => re.test(`/mes-retours/lien/fmh_${'A'.repeat(43)}`))).toBe(true)
    expect(ignore?.some((re) => re.test('/mes-retours'))).toBe(false)
  })
})
