import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const m = vi.hoisted(() => ({ rateLimit: vi.fn(), create: vi.fn() }))

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: m.rateLimit }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/partners/applications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/partners/applications')>()),
  createPartnerApplication: m.create,
}))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.dz' } }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
// Tests du programme partenaires : exécutés programme ouvert. Le cas masqué
// (404) est couvert par __tests__/app/partner-program-hidden.test.tsx.
vi.mock('@/lib/partner-program', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/partner-program')>()),
  PARTNER_PROGRAM_ENABLED: true,
}))

import { POST } from '@/app/api/partner-applications/route'

const valid = {
  companyName: 'Sites SARL', platformName: 'Flowmerce Sites', website: 'https://sites.example.dz',
  contactName: 'Karim Haddad', email: 'karim@sites.dz', phone: '',
  shopCount: '51-200', technology: 'custom', message: 'Nous hébergeons 120 boutiques algériennes.',
}
const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/partner-applications', {
    method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': '1.2.3.4' },
  }))

beforeEach(() => {
  vi.clearAllMocks()
  m.rateLimit.mockResolvedValue(true)
  m.create.mockResolvedValue({ id: 'app-1' })
})

describe('POST /api/partner-applications', () => {
  it('201 : candidature enregistrée', async () => {
    const res = await post(valid)
    expect(res.status).toBe(201)
    expect(m.create).toHaveBeenCalledWith(expect.objectContaining({ email: 'karim@sites.dz' }))
  })

  it('422 : formulaire invalide, message en français, aucun quota consommé', async () => {
    const res = await post({ ...valid, technology: 'wix' })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('Veuillez remplir tous les champs obligatoires.')
    expect(m.rateLimit).not.toHaveBeenCalled()
    expect(m.create).not.toHaveBeenCalled()
  })

  it('champ piège rempli : 200 simulé, rien d’enregistré', async () => {
    const res = await post({ ...valid, website_confirm: 'http://spam' })
    expect(res.status).toBe(200)
    expect(m.create).not.toHaveBeenCalled()
  })

  it('429 : quota par IP ou par e-mail dépassé', async () => {
    m.rateLimit.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const res = await post(valid)
    expect(res.status).toBe(429)
    expect(m.rateLimit.mock.calls[1][0]).toBe('partner-apply:email:karim@sites.dz')
    expect(m.create).not.toHaveBeenCalled()
  })

  it('503 si l’enregistrement échoue', async () => {
    m.create.mockRejectedValue(new Error('db'))
    expect((await post(valid)).status).toBe(503)
  })
})
