// Code e-mail exigé pour définir un mot de passe depuis une session
// partenaire (la session peut être détenue par la plateforme).

import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  userFind:       vi.fn(),
  userUpdateMany: vi.fn(),
  auditCreate:    vi.fn(),
  rateLimit:      vi.fn(),
  sendMail:       vi.fn(),
  logError:       vi.fn(),
  logWarn:        vi.fn(),
  logInfo:        vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user:              { findUnique: h.userFind, updateMany: h.userUpdateMany },
    partnerAuditEvent: { create: h.auditCreate },
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/partners/mail', () => ({ sendPartnerEmail: (...a: unknown[]) => h.sendMail(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: h.logWarn, info: h.logInfo } }))

import { sendPasswordSetupCode, verifyPasswordSetupCode } from '@/lib/partners/password-setup'
import { hashToken } from '@/lib/partners/crypto'

const IP = '198.51.100.9'
const FUTURE = () => new Date(Date.now() + 300_000)

const user = (over: Record<string, unknown> = {}) => ({
  id: 'u1', email: 'ahmed@exemple.com', password: null, role: 'VENDOR', vendor: { id: 'v1' },
  passwordSetupCodeHash: null, passwordSetupCodeExpiresAt: null, passwordSetupCodeAttempts: 0, ...over,
})

/** Code brut envoyé dans le dernier e-mail (corps texte). */
function sentCode(): string {
  const text: string = h.sendMail.mock.calls.at(-1)![2]
  return text.match(/\b\d{6}\b/)![0]
}

beforeEach(() => {
  vi.clearAllMocks()
  h.userFind.mockResolvedValue(user())
  h.userUpdateMany.mockResolvedValue({ count: 1 })
  h.auditCreate.mockResolvedValue({})
  h.rateLimit.mockResolvedValue(true)
  h.sendMail.mockResolvedValue(undefined)
})

describe('sendPasswordSetupCode', () => {
  it('stocke le code haché (lié au compte), 10 min, essais remis à 0, et l’envoie à l’adresse du compte', async () => {
    expect(await sendPasswordSetupCode('u1', IP)).toEqual({ ok: true })
    expect(h.rateLimit).toHaveBeenCalledWith('partners:password-code:u1', 3, 900_000)

    const code = sentCode()
    const [to, subject] = h.sendMail.mock.calls[0]
    expect(to).toBe('ahmed@exemple.com')
    expect(subject).toBe('Votre code pour définir un mot de passe Flowmerce')

    const arg = h.userUpdateMany.mock.calls[0][0]
    expect(arg.where).toEqual({ id: 'u1', password: null })
    expect(arg.data.passwordSetupCodeHash).toBe(hashToken(`u1:${code}`))
    expect(arg.data.passwordSetupCodeAttempts).toBe(0)
    const ttl = arg.data.passwordSetupCodeExpiresAt.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(595_000)
    expect(ttl).toBeLessThanOrEqual(600_000)
    // Le code est stocké avant l'envoi.
    expect(h.userUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(h.sendMail.mock.invocationCallOrder[0])
  })

  it('ne journalise ni n’audite le code', async () => {
    await sendPasswordSetupCode('u1', IP)
    const code = sentCode()
    const traces = JSON.stringify([h.auditCreate, h.logError, h.logWarn, h.logInfo].map((f) => f.mock.calls))
    expect(traces).not.toContain(code)
    expect(JSON.stringify(h.userUpdateMany.mock.calls)).not.toContain(`"${code}"`)
  })

  it('limite atteinte → rate_limited, rien stocké ni envoyé', async () => {
    h.rateLimit.mockResolvedValue(false)
    expect(await sendPasswordSetupCode('u1', IP)).toEqual({ ok: false, code: 'rate_limited' })
    expect(h.userUpdateMany).not.toHaveBeenCalled()
    expect(h.sendMail).not.toHaveBeenCalled()
  })

  it('compte avec mot de passe, administrateur ou introuvable → not_applicable', async () => {
    h.userFind.mockResolvedValueOnce(user({ password: 'bcrypt' }))
    expect(await sendPasswordSetupCode('u1', IP)).toEqual({ ok: false, code: 'not_applicable' })
    h.userFind.mockResolvedValueOnce(user({ role: 'ADMIN' }))
    expect(await sendPasswordSetupCode('u1', IP)).toEqual({ ok: false, code: 'not_applicable' })
    h.userFind.mockResolvedValueOnce(null)
    expect(await sendPasswordSetupCode('u1', IP)).toEqual({ ok: false, code: 'not_applicable' })
    expect(h.sendMail).not.toHaveBeenCalled()
    expect(h.userUpdateMany).not.toHaveBeenCalled()
  })

  it('mot de passe défini entre-temps (count 0) → not_applicable, aucun envoi', async () => {
    h.userUpdateMany.mockResolvedValue({ count: 0 })
    expect(await sendPasswordSetupCode('u1', IP)).toEqual({ ok: false, code: 'not_applicable' })
    expect(h.sendMail).not.toHaveBeenCalled()
  })

  it('échec d’envoi → send_failed, journal sans code', async () => {
    h.sendMail.mockRejectedValue(new Error('smtp down'))
    expect(await sendPasswordSetupCode('u1', IP)).toEqual({ ok: false, code: 'send_failed' })
    expect(h.logError).toHaveBeenCalledWith('partners.password_code_send_error', { userId: 'u1' })
  })
})

describe('verifyPasswordSetupCode', () => {
  const CODE = '123456'
  const stored = (over: Record<string, unknown> = {}) =>
    user({ passwordSetupCodeHash: hashToken(`u1:${CODE}`), passwordSetupCodeExpiresAt: FUTURE(), ...over })

  it('bon code → ok, après réservation atomique d’un essai', async () => {
    h.userFind.mockResolvedValue(stored())
    expect(await verifyPasswordSetupCode('u1', CODE)).toEqual({ ok: true })
    expect(h.userUpdateMany).toHaveBeenCalledWith({
      where: { id: 'u1', passwordSetupCodeAttempts: { lt: 5 } },
      data:  { passwordSetupCodeAttempts: { increment: 1 } },
    })
  })

  it('mauvais code ou format invalide → invalid_code', async () => {
    h.userFind.mockResolvedValue(stored())
    expect(await verifyPasswordSetupCode('u1', '654321')).toEqual({ ok: false, code: 'invalid_code' })
    expect(await verifyPasswordSetupCode('u1', '12345')).toEqual({ ok: false, code: 'invalid_code' })
    expect(await verifyPasswordSetupCode('u1', '')).toEqual({ ok: false, code: 'invalid_code' })
  })

  it('code d’un autre compte → invalid_code (condensat lié au compte)', async () => {
    h.userFind.mockResolvedValue(stored({ passwordSetupCodeHash: hashToken(`u2:${CODE}`) }))
    expect(await verifyPasswordSetupCode('u1', CODE)).toEqual({ ok: false, code: 'invalid_code' })
  })

  it('code expiré ou absent → expired_code', async () => {
    h.userFind.mockResolvedValueOnce(stored({ passwordSetupCodeExpiresAt: new Date(Date.now() - 1) }))
    expect(await verifyPasswordSetupCode('u1', CODE)).toEqual({ ok: false, code: 'expired_code' })
    h.userFind.mockResolvedValueOnce(user())
    expect(await verifyPasswordSetupCode('u1', CODE)).toEqual({ ok: false, code: 'expired_code' })
  })

  it('5 essais épuisés (réservation count 0) → too_many_attempts, même avec le bon code', async () => {
    h.userFind.mockResolvedValue(stored())
    h.userUpdateMany.mockResolvedValue({ count: 0 })
    expect(await verifyPasswordSetupCode('u1', CODE)).toEqual({ ok: false, code: 'too_many_attempts' })
  })
})
