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

  it('masque le jeton du lien « mot de passe oublié »', () => {
    expect(redact(ev('https://app.example.com/auth/nouveau-mot-de-passe/abc-DEF_123')).url)
      .toBe('https://app.example.com/auth/nouveau-mot-de-passe/[token]')
  })

  it("masque le jeton du lien d'invitation", () => {
    expect(redact(ev('https://app.example.com/invite/abc-DEF_123')).url)
      .toBe('https://app.example.com/invite/[token]')
  })

  it('laisse /mes-retours tel quel', () => {
    expect(redact(ev('https://app.example.com/mes-retours?lien=invalide')).url).toBe(
      'https://app.example.com/mes-retours?lien=invalide',
    )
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

  it.each(['/dashboard/refusals', '/dashboard/customers', '/admin/vendors'])(
    'retire la recherche de %s (téléphone, e-mail ou nom), garde le reste', (path) => {
      for (const q of ['0555112233', 'client%40exemple.dz', 'Amina+B']) {
        expect(redact(ev(`https://a.com${path}?q=${q}&page=2`)).url).toBe(`https://a.com${path}?page=2`)
      }
    })

  it('garde les paramètres des pages publiques', () => {
    expect(redact(ev('https://a.com/docs?q=api')).url).toBe('https://a.com/docs?q=api')
    expect(redact(ev('https://a.com/dashboards?q=api')).url).toBe('https://a.com/dashboards?q=api')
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
