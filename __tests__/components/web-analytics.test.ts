import { describe, it, expect, vi } from 'vitest'

// Module client de Vercel : inutile ici, seul `redact` est exercé.
vi.mock('@vercel/analytics/next', () => ({ Analytics: () => null }))

import { redact } from '@/components/layout/WebAnalytics'

const ev = (url: string) => ({ type: 'pageview' as const, url })

describe('redact (Vercel Web Analytics)', () => {
  it('masque le jeton du lien WhatsApp de /mes-retours/lien/…', () => {
    const out = redact(ev(`https://app.example.com/mes-retours/lien/fmh_${'A'.repeat(43)}`)).url
    expect(out).not.toContain('fmh_')
    expect(out).toContain('/mes-retours/lien/[token]')
  })

  it('laisse /mes-retours tel quel', () => {
    expect(redact(ev('https://app.example.com/mes-retours?lien=invalide')).url).toBe(
      'https://app.example.com/mes-retours?lien=invalide',
    )
  })

  it('retire le jeton d’invitation (fragment) de /espace-partenaire/activation', () => {
    const out = redact(ev(`https://app.example.com/espace-partenaire/activation#fpi_${'A'.repeat(43)}`)).url
    expect(out).not.toContain('fpi_')
    expect(out).not.toContain('#')
    expect(out).toContain('/espace-partenaire/activation')
  })

  it('retire la query de /connect/authorize', () => {
    const out = redact(ev('https://app.example.com/connect/authorize?request=fmr_abc')).url
    expect(out).not.toContain('fmr_')
    expect(out).not.toContain('?')
    expect(out).toContain('/connect/authorize')
  })

  it('retire la query et le hash de /connect/entree', () => {
    const out = redact(ev('https://app.example.com/connect/entree?ticket=fmt_x#y')).url
    expect(out).not.toContain('fmt_')
    expect(out).not.toContain('#')
    expect(out).not.toContain('?')
    expect(out).toContain('/connect/entree')
  })

  it('retire callbackUrl de /auth/login mais garde les autres paramètres', () => {
    const out = redact(
      ev('https://app.example.com/auth/login?callbackUrl=%2Fconnect%2Fauthorize%3Frequest%3Dfmr_abc&registered=1'),
    ).url
    expect(out).not.toContain('fmr_')
    expect(out).not.toContain('callbackUrl')
    expect(out).toContain('registered=1')
  })

  it('garde les redactions existantes', () => {
    expect(redact(ev('https://a.com/return/tok123')).url).toContain('/return/[token]')
    expect(redact(ev('https://a.com/dashboard/claims/abc')).url).toContain('/dashboard/claims/[claimId]')
    expect(redact(ev('https://a.com/admin/clients/v1')).url).toContain('/admin/clients/[vendorId]')
  })

  it("renvoie '/' pour une URL illisible", () => {
    expect(redact(ev('not a url')).url).toBe('/')
  })
})
