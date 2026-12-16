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

  it('garde les redactions existantes', () => {
    expect(redact(ev('https://a.com/return/tok123')).url).toContain('/return/[token]')
    expect(redact(ev('https://a.com/dashboard/claims/abc')).url).toContain('/dashboard/claims/[claimId]')
    expect(redact(ev('https://a.com/admin/clients/v1')).url).toContain('/admin/clients/[vendorId]')
  })

  it("renvoie '/' pour une URL illisible", () => {
    expect(redact(ev('not a url')).url).toBe('/')
  })
})
