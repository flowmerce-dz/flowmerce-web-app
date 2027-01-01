// Écran d'accord montré avant le tableau de bord, et son action serveur.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const h = vi.hoisted(() => ({
  session: vi.fn(), active: vi.fn(), signOutUrl: vi.fn(), must: vi.fn(), record: vi.fn(), vendor: vi.fn(), logError: vi.fn(),
}))
vi.mock('@/lib/getSession', () => ({ getSessionServer: () => h.session() }))
vi.mock('@/lib/partners/session', () => ({ assertPartnerSessionActive: h.active, partnerSignOutUrl: h.signOutUrl }))
vi.mock('@/lib/prisma', () => ({ prisma: { vendor: { findUnique: h.vendor } } }))
vi.mock('@/lib/services/vendor-terms', () => ({ mustAcceptTerms: h.must, recordTermsAcceptance: h.record }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`) } }))

import AcceptTermsPage, { metadata } from '@/app/conditions/accepter/page'
import { acceptTermsAction } from '@/app/conditions/accepter/actions'
import { TERMS_VERSION } from '@/lib/terms'

const user = (over = {}) => ({ user: { id: 'u1', role: 'VENDOR', email: 'v@shop.test', ...over } })
const page = (suite?: string) => AcceptTermsPage({ searchParams: Promise.resolve({ suite }) })
const submit = (fields: Record<string, string>) => {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return acceptTermsAction({}, form)
}

beforeEach(() => {
  vi.resetAllMocks()
  h.session.mockResolvedValue(user())
  h.signOutUrl.mockResolvedValue('/')
  h.must.mockResolvedValue(true)
  h.vendor.mockResolvedValue({ id: 'v1' })
})

describe('écran', () => {
  it('résumé mot pour mot, liens en nouvel onglet, case décochée, deux boutons, noindex', async () => {
    const html = renderToStaticMarkup(await page('/dashboard/claims'))
    const text = html.replace(/’/g, "'")
    for (const line of [
      "Demandez l'accord du client avant de partager un colis refusé.",
      'Signalez seulement des refus réels et corrigez vos erreurs.',
      "Ne refusez pas un client uniquement à cause de son score.",
      'Vous confirmez et payez les colis créés chez vos transporteurs.',
      "J'ai lu et j'accepte les conditions d'utilisation de Flowmerce",
      'Continuer</button>', 'Se déconnecter</button>',
    ]) expect(text).toContain(line)
    for (const path of ['/conditions', '/confidentialite']) {
      expect(html.match(new RegExp(`<a [^>]*href="${path}"[^>]*>`))?.[0]).toContain('target="_blank"')
    }
    const box = html.match(/<input[^>]*type="checkbox"[^>]*>/)![0]
    expect(box).toContain('required')
    expect(box).not.toMatch(/ checked/)
    expect(html).toContain('name="suite" value="/dashboard/claims"')
    expect(metadata.robots).toMatchObject({ index: false })
  })

  it('adresse extérieure dans le lien : remplacée par le tableau de bord', async () => {
    expect(renderToStaticMarkup(await page('https://pirate.test'))).toContain('name="suite" value="/dashboard"')
  })

  it('déjà d’accord ou administrateur : pas d’écran', async () => {
    h.must.mockResolvedValue(false)
    await expect(page('/dashboard/claims')).rejects.toThrow('REDIRECT:/dashboard/claims')
    h.must.mockResolvedValue(true)
    h.session.mockResolvedValue(user({ role: 'ADMIN' }))
    await expect(page()).rejects.toThrow('REDIRECT:/dashboard')
  })

  it('sans session : connexion, puis la page demandée', async () => {
    h.session.mockResolvedValue(null)
    await expect(page('/dashboard/claims')).rejects.toThrow('REDIRECT:/auth/login?callbackUrl=%2Fdashboard%2Fclaims')
  })
})

describe('action', () => {
  it.each([[{}], [{ terms: '' }], [{ terms: 'on' }], [{ terms: '2026-01-01' }]])('%o : refusé, rien d’enregistré', async (fields) => {
    expect(await submit(fields as Record<string, string>)).toEqual({ error: expect.any(String) })
    expect(h.record).not.toHaveBeenCalled()
  })

  it('accord : boutique de la session, puis la page demandée', async () => {
    await expect(submit({ terms: TERMS_VERSION, suite: '/dashboard/claims/c1', vendorId: 'autre' })).rejects.toThrow('REDIRECT:/dashboard/claims/c1')
    expect(h.vendor).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u1' } }))
    expect(h.record).toHaveBeenCalledExactlyOnceWith('v1')
  })

  it.each(['https://pirate.test', '//pirate.test', '/\\pirate.test', 'javascript:alert(1)', '/admin', '/dashboard?x=//pirate.test'])(
    'redirection vers %s refusée', async (suite) => {
      await expect(submit({ terms: TERMS_VERSION, suite })).rejects.toThrow(/^REDIRECT:\/dashboard$/)
    })

  it('session absente ou partenaire terminée : rien d’enregistré', async () => {
    h.active.mockRejectedValueOnce(new Error('REDIRECT:/connect/session-terminee'))
    await expect(submit({ terms: TERMS_VERSION })).rejects.toThrow('/connect/session-terminee')
    h.session.mockResolvedValue(null)
    await expect(submit({ terms: TERMS_VERSION })).rejects.toThrow('REDIRECT:/auth/login')
    expect(h.record).not.toHaveBeenCalled()
  })

  it('base indisponible : message, et journal sans donnée personnelle', async () => {
    h.record.mockRejectedValue(new Error('échec pour v@shop.test'))
    expect(await submit({ terms: TERMS_VERSION })).toEqual({ error: 'Service temporairement indisponible. Réessayez.' })
    expect(JSON.stringify(h.logError.mock.calls)).not.toContain('v@shop.test')
  })
})
