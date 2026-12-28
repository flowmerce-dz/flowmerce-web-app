// Server Action de /mes-retours : demande de code par e-mail.
// La réponse est la même pour une adresse connue, inconnue ou un envoi en
// échec ; l'e-mail part après la réponse (`after()`), au client final, et
// aucun envoi réel n'a lieu ici (lib/email simulé).

import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  after:       vi.fn(),
  sendEmail:   vi.fn(),
  claimCount:  vi.fn(),
  codeCreate:  vi.fn(),
  codeUpdate:  vi.fn(),
  rateLimit:   vi.fn(),
  logError:    vi.fn(),
  headers:     new Headers({ 'x-forwarded-for': '198.51.100.7' }),
}))

vi.mock('next/server', () => ({ after: (task: () => Promise<void>) => h.after(task) }))
vi.mock('next/headers', () => ({ headers: async () => h.headers, cookies: async () => ({ set: vi.fn() }) }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: (...a: unknown[]) => h.sendEmail(...a),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    claim:              { count: h.claimCount },
    customerAccessCode: { create: h.codeCreate, updateMany: h.codeUpdate },
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: {} }))

import { requestCodeAction } from '@/app/mes-retours/actions'

const EMAIL = 'Karim.B@Exemple.com'
let deferred: (() => Promise<void>)[] = []

beforeEach(() => {
  vi.clearAllMocks()
  deferred = []
  h.after.mockImplementation((task: () => Promise<void>) => { deferred.push(task) })
  h.rateLimit.mockResolvedValue(true)
  h.claimCount.mockResolvedValue(1)
  h.codeUpdate.mockResolvedValue({ count: 0 })
  h.codeCreate.mockResolvedValue({})
  h.sendEmail.mockResolvedValue(undefined)
})

async function afterResponse() {
  for (const t of deferred.splice(0)) await t()
}

describe('requestCodeAction', () => {
  it('même réponse pour une adresse connue, inconnue ou un envoi en échec', async () => {
    const responses = []

    h.claimCount.mockResolvedValue(3)
    responses.push(await requestCodeAction(EMAIL))
    await afterResponse()
    expect(h.sendEmail).toHaveBeenCalledTimes(1)

    h.claimCount.mockResolvedValue(0)
    responses.push(await requestCodeAction(EMAIL))
    await afterResponse()
    expect(h.sendEmail).toHaveBeenCalledTimes(1)

    h.claimCount.mockResolvedValue(3)
    h.sendEmail.mockRejectedValue(new Error('550 <karim.b@exemple.com> refused'))
    responses.push(await requestCodeAction(EMAIL))
    await afterResponse()
    expect(h.sendEmail).toHaveBeenCalledTimes(2)

    expect(responses).toEqual([{ ok: true }, { ok: true }, { ok: true }])
    const logged = JSON.stringify(h.logError.mock.calls)
    expect(logged).not.toMatch(/karim/i)
    expect(logged).not.toContain('550')
  })

  it('envoi planifié avec after() : rien n’est envoyé avant la fin de la réponse', async () => {
    await requestCodeAction(EMAIL)
    expect(h.after).toHaveBeenCalledTimes(1)
    expect(h.claimCount).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
  })

  it('destinataire : le client final, à son adresse normalisée, et personne d’autre', async () => {
    await requestCodeAction(EMAIL)
    await afterResponse()
    expect(h.sendEmail).toHaveBeenCalledTimes(1)
    const mail = h.sendEmail.mock.calls[0][0] as Record<string, unknown>
    expect(Object.keys(mail).sort()).toEqual(['audience', 'html', 'subject', 'text', 'to'])
    expect(mail.audience).toBe('customer')
    expect(mail.to).toBe('karim.b@exemple.com')
    expect(mail.subject).toBe('Votre code d’accès à vos retours Flowmerce')
    expect(mail.text).toMatch(/\b\d{6}\b/)
  })

  it('adresse invalide ou limite atteinte : erreur affichée, rien de planifié', async () => {
    expect(await requestCodeAction('pas-une-adresse')).toEqual({ ok: false, error: 'Saisissez une adresse e-mail valide.' })
    h.rateLimit.mockResolvedValue(false)
    expect(await requestCodeAction(EMAIL)).toEqual({ ok: false, error: 'Trop de demandes. Réessayez dans quelques minutes.' })
    expect(h.after).not.toHaveBeenCalled()
  })
})
