// Journal des requêtes de `next dev` : il écrit l'URL complète. Les URL qui portent
// un ticket, une demande de connexion ou un jeton de retour en sont écartées.

import { describe, expect, it } from 'vitest'
import nextConfig from '@/next.config'

const ignore = (url: string) =>
  (nextConfig.logging && nextConfig.logging.incomingRequests && typeof nextConfig.logging.incomingRequests === 'object'
    ? nextConfig.logging.incomingRequests.ignore ?? []
    : []
  ).some((pattern) => pattern.test(url))

describe('next.config logging.incomingRequests', () => {
  it('écarte les URL qui portent un ticket, une demande ou un jeton de retour', () => {
    expect(ignore('/connect/entree?ticket=fmt_abcdefgh')).toBe(true)
    expect(ignore('/connect/authorize?request=fmr_abcdefgh')).toBe(true)
    expect(ignore('/return/ret_abcdefgh')).toBe(true)
    expect(ignore('/api/return/ret_abcdefgh/vendor-info')).toBe(true)
    expect(ignore('/auth/nouveau-mot-de-passe/abcdefgh')).toBe(true)
    expect(ignore('/invite/abcdefgh')).toBe(true)
    expect(ignore('/dashboard/refusals?q=0555112233')).toBe(true)
  })

  it('garde les autres requêtes dans le journal', () => {
    for (const url of ['/dashboard', '/connect/erreur', '/connect/session-terminee', '/api/v1/returns', '/api/partners/token', '/auth/login', '/auth/mot-de-passe-oublie']) {
      expect(ignore(url)).toBe(false)
    }
  })
})
