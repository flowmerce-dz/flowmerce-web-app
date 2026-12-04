// GET /mes-retours/lien/[token] : bouton « Détails » de la notification
// WhatsApp. Ouvre une session de 10 minutes puis redirige vers /mes-retours,
// une adresse sans jeton ; jamais de cache ni de Referer.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { openHistoryLink, logError } = vi.hoisted(() => ({ openHistoryLink: vi.fn(), logError: vi.fn() }))

vi.mock('@/lib/customer-history', () => ({
  CUSTOMER_SESSION_TTL_MS: 600_000,
  openHistoryLink: (...a: unknown[]) => openHistoryLink(...a),
}))
vi.mock('@/lib/logger', () => ({ log: { error: logError, warn: vi.fn(), info: vi.fn() } }))

import { GET } from '@/app/mes-retours/lien/[token]/route'

const TOKEN = `fmh_${'A'.repeat(43)}`

function call(token = TOKEN) {
  const req = new NextRequest(`https://app.flowmerce.test/mes-retours/lien/${token}`, {
    headers: { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' },
  })
  return GET(req, { params: Promise.resolve({ token }) })
}

describe('GET /mes-retours/lien/[token]', () => {
  beforeEach(() => vi.clearAllMocks())

  it('lien valable : cookie de session limité à /mes-retours, redirection sans jeton', async () => {
    openHistoryLink.mockResolvedValue({ ok: true, sessionToken: 'fmx_session' })
    const res = await call()

    expect(openHistoryLink).toHaveBeenCalledWith(TOKEN, '198.51.100.7')
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://app.flowmerce.test/mes-retours')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')

    const cookie = res.cookies.get('fm_customer_session')
    expect(cookie?.value).toBe('fmx_session')
    expect(cookie?.httpOnly).toBe(true)
    expect(cookie?.path).toBe('/mes-retours')
    expect(cookie?.maxAge).toBe(600)
  })

  it('lien invalide ou révoqué : ?lien=invalide, aucun cookie', async () => {
    openHistoryLink.mockResolvedValue({ ok: false, code: 'invalid_link' })
    const res = await call()
    expect(res.headers.get('location')).toBe('https://app.flowmerce.test/mes-retours?lien=invalide')
    expect(res.cookies.get('fm_customer_session')).toBeUndefined()
  })

  it('trop d’ouvertures : ?lien=limite', async () => {
    openHistoryLink.mockResolvedValue({ ok: false, code: 'rate_limited' })
    const res = await call()
    expect(res.headers.get('location')).toBe('https://app.flowmerce.test/mes-retours?lien=limite')
  })

  it('erreur inattendue : ?lien=invalide, jeton absent du journal', async () => {
    openHistoryLink.mockRejectedValue(new Error(`db down ${TOKEN}`))
    const res = await call()
    expect(res.headers.get('location')).toBe('https://app.flowmerce.test/mes-retours?lien=invalide')
    expect(JSON.stringify(logError.mock.calls)).not.toContain(TOKEN)
  })
})
