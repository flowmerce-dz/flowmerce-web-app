// Liste d'attente publique : succès, doublon silencieux, piège à robots.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'

const mockPrisma = { waitlistEntry: { create: vi.fn() } }
const mockSendEmail = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.test' } }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: mockSendEmail,
}))
// after() exige un contexte de requête Next, absent en test : le callback est
// exécuté immédiatement pour que l'envoi reste observable.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const VALID = {
  name:     'Amina Benali',
  shopName: 'Boutique <Lumière>',
  phone:    '+213 555 12 34 56',
  email:    'Amina@Example.com',
}

function post(body: unknown) {
  return new NextRequest('http://localhost:3000/api/waitlist', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}

async function callRoute(body: unknown) {
  const { POST } = await import('@/app/api/waitlist/route')
  const res = await POST(post(body))
  return { status: res.status, json: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.waitlistEntry.create.mockResolvedValue({ id: 'w-1' })
})

describe('POST /api/waitlist', () => {
  it('enregistre la demande et prévient l’équipe, champs échappés', async () => {
    const res = await callRoute(VALID)

    expect(res).toEqual({ status: 200, json: { ok: true } })
    expect(mockPrisma.waitlistEntry.create).toHaveBeenCalledWith({
      data: {
        name:     'Amina Benali',
        shopName: 'Boutique <Lumière>',
        phone:    '0555123456',          // normalisé au format national
        email:    'amina@example.com',   // en minuscules
      },
    })

    expect(mockSendEmail).toHaveBeenCalledTimes(1)
    const mail = mockSendEmail.mock.calls[0][0]
    expect(mail.to).toBe('contact@flowmerce-dz.com')
    expect(mail.subject).toBe("Nouvelle inscription — liste d'attente")
    expect(mail.html).toContain('Boutique &lt;Lumière&gt;')
    expect(mail.html).not.toContain('<Lumière>')
    expect(mail.html).toContain('0555123456')
    expect(mail.html).toContain('amina@example.com')
  })

  it('répond le même succès pour un email déjà inscrit, sans renvoyer d’email', async () => {
    const first = await callRoute(VALID)
    expect(mockSendEmail).toHaveBeenCalledTimes(1)

    mockPrisma.waitlistEntry.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
    )
    const second = await callRoute(VALID)

    expect(second).toEqual(first)
    expect(mockSendEmail).toHaveBeenCalledTimes(1)
  })

  it('ignore silencieusement une soumission dont le champ piège est rempli', async () => {
    const res = await callRoute({ ...VALID, fm_hp: 'http://spam.example' })

    expect(res).toEqual({ status: 200, json: { ok: true } })
    expect(mockPrisma.waitlistEntry.create).not.toHaveBeenCalled()
    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('accepte une saisie dont le navigateur a rempli un champ « website »', async () => {
    // Régression : l'ancien piège s'appelait `website` et l'autofill le remplissait.
    const res = await callRoute({ ...VALID, website: 'https://ma-boutique.dz', fm_hp: '' })

    expect(res.status).toBe(200)
    expect(mockPrisma.waitlistEntry.create).toHaveBeenCalledTimes(1)
  })

  it('refuse un numéro qui n’est pas algérien', async () => {
    const res = await callRoute({ ...VALID, phone: '+33 6 12 34 56 78' })

    expect(res.status).toBe(422)
    expect(mockPrisma.waitlistEntry.create).not.toHaveBeenCalled()
  })

  it('n’échoue pas si l’email de notification ne part pas', async () => {
    mockSendEmail.mockRejectedValueOnce(new Error('SMTP down'))
    const res = await callRoute(VALID)
    expect(res.status).toBe(200)
  })
})

describe('algerianPhoneSchema', () => {
  it.each([
    ['0555 12 34 56', '0555123456'],
    ['06.61.23.45.67', '0661234567'],
    ['00213 770 12 34 56', '0770123456'],
    ['021 23 45 67', '021234567'],
  ])('accepte %s', async (input, expected) => {
    const { algerianPhoneSchema } = await import('@/lib/waitlist')
    expect(algerianPhoneSchema.parse(input)).toBe(expected)
  })

  it.each(['0855123456', '055512345', '+2130555123456', 'abc'])('refuse %s', async (input) => {
    const { algerianPhoneSchema } = await import('@/lib/waitlist')
    expect(algerianPhoneSchema.safeParse(input).success).toBe(false)
  })
})
