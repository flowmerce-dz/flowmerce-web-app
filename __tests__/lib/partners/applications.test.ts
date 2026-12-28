import { describe, it, expect, beforeEach, vi } from 'vitest'

const m = vi.hoisted(() => ({
  create:    vi.fn(),
  sendEmail: vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.dz' } }))
vi.mock('@/lib/prisma', () => ({ prisma: { partnerApplication: { create: m.create } } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: m.sendEmail,
}))

import { applicationSchema, createPartnerApplication } from '@/lib/partners/applications'

const ERR = {
  required: 'required', emailInvalid: 'email', urlInvalid: 'url', phoneInvalid: 'phone', messageShort: 'short', html: 'html',
}
const valid = {
  companyName: 'Sites SARL', platformName: 'Flowmerce Sites', website: 'sites.example.dz',
  contactName: 'Karim Haddad', email: 'Karim@Sites.dz', phone: '+213 555 12 34 56',
  shopCount: '51-200', technology: 'custom', message: 'Nous hébergeons 120 boutiques algériennes.',
}

beforeEach(() => {
  vi.clearAllMocks()
  m.sendEmail.mockResolvedValue(undefined)
  m.create.mockImplementation(async ({ data }: { data: object }) => ({
    id: 'app-1', status: 'NEW', createdAt: new Date('2026-12-04T09:00:00Z'), adminNote: null, partnerAppId: null, ...data,
  }))
})

describe('formulaire « Devenir partenaire » — validation', () => {
  const parse = (over: Record<string, unknown>) => applicationSchema(ERR).safeParse({ ...valid, ...over })

  it('site complété en https://, e-mail en minuscules', () => {
    const r = parse({})
    expect(r.success && r.data.website).toBe('https://sites.example.dz')
    expect(r.success && r.data.email).toBe('karim@sites.dz')
  })

  it('refuse une adresse de site non web (javascript:, sans domaine)', () => {
    expect(parse({ website: 'javascript:alert(1)' }).success).toBe(false)
    expect(parse({ website: 'localhost' }).success).toBe(false)
  })

  it('refuse le HTML, une tranche ou une technologie inconnue, un message trop court', () => {
    expect(parse({ companyName: '<b>x</b>' }).success).toBe(false)
    expect(parse({ shopCount: '5000' }).success).toBe(false)
    expect(parse({ technology: 'wix' }).success).toBe(false)
    expect(parse({ message: 'trop court' }).success).toBe(false)
  })

  it('téléphone facultatif, mais valide s’il est fourni', () => {
    expect(parse({ phone: '' }).success).toBe(true)
    expect(parse({ phone: 'appelez-moi' }).success).toBe(false)
  })
})

describe('enregistrement et alertes', () => {
  const input = () => {
    const r = applicationSchema(ERR).safeParse(valid)
    if (!r.success) throw new Error('fixture')
    return r.data
  }

  it('enregistre, accuse réception au candidat (3 langues) et alerte la boîte Flowmerce', async () => {
    await createPartnerApplication(input())

    expect(m.create.mock.calls[0][0].data).toMatchObject({ email: 'karim@sites.dz', locale: 'fr', phone: '+213 555 12 34 56' })

    const ack = m.sendEmail.mock.calls.find((c) => c[0].to === 'karim@sites.dz')![0]
    expect(ack.text).toContain('مرحباً Karim')
    expect(ack.text).toContain('Hello Karim')
    expect(ack.text).toContain('Bonjour Karim')
    expect(ack.text).toContain('https://app.flowmerce.dz/docs/developpeurs/partenaires')

    const admin = m.sendEmail.mock.calls.find((c) => c[0].to === 'contact@flowmerce-dz.com')![0]
    expect(admin.replyTo).toContain('karim@sites.dz')
    expect(admin.text).toContain('https://app.flowmerce.dz/admin/partenaires/demandes/app-1')
  })

  it('un envoi en échec n’empêche ni l’autre, ni l’enregistrement', async () => {
    m.sendEmail.mockRejectedValueOnce(new Error('smtp'))
    await expect(createPartnerApplication(input())).resolves.toMatchObject({ id: 'app-1' })
    expect(m.sendEmail).toHaveBeenCalledTimes(2)
  })

  it('les champs du candidat sont échappés dans l’e-mail de l’équipe', async () => {
    const r = applicationSchema().safeParse({ ...valid, message: 'Bonjour & bienvenue, nous avons 120 boutiques.' })
    if (!r.success) throw new Error('fixture')
    await createPartnerApplication(r.data)
    const admin = m.sendEmail.mock.calls.find((c) => c[0].to === 'contact@flowmerce-dz.com')![0]
    expect(admin.html).toContain('Bonjour &amp; bienvenue')
  })
})
