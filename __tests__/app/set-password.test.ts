import { describe, it, expect, vi, beforeEach } from 'vitest'
import bcrypt from 'bcryptjs'

const m = vi.hoisted(() => ({
  checkVendorAccess: vi.fn(),
  getSessionServer: vi.fn(),
  updateMany: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  logInfo: vi.fn(),
  verifyCode: vi.fn(),
  sendCode: vi.fn(),
}))

vi.mock('@/lib/vendorGuard', () => ({ checkVendorAccess: m.checkVendorAccess }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: m.getSessionServer }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { updateMany: m.updateMany } } }))
vi.mock('@/lib/logger', () => ({ log: { error: m.logError, warn: m.logWarn, info: m.logInfo } }))
vi.mock('@/lib/partners/password-setup', () => ({
  verifyPasswordSetupCode: (...a: unknown[]) => m.verifyCode(...a),
  sendPasswordSetupCode:   (...a: unknown[]) => m.sendCode(...a),
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }),
}))

import { sendPasswordCodeAction, setPasswordAction } from '@/app/dashboard/mot-de-passe/actions'

const PASSWORD = 'Sup3r-secret-pass'

function form(password: string, confirm: string = password, code?: string) {
  const fd = new FormData()
  fd.set('password', password)
  fd.set('confirmPassword', confirm)
  if (code !== undefined) fd.set('code', code)
  return fd
}

const partnerSession = { user: { id: 'u1', authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1' } }

beforeEach(() => {
  vi.clearAllMocks()
  m.checkVendorAccess.mockResolvedValue(undefined)
  m.getSessionServer.mockResolvedValue({ user: { id: 'u1' } })
  m.updateMany.mockResolvedValue({ count: 1 })
  m.verifyCode.mockResolvedValue({ ok: true })
  m.sendCode.mockResolvedValue({ ok: true })
})

describe('setPasswordAction', () => {
  it('succès : updateMany conditionné à password null, hash bcrypt valide', async () => {
    expect(await setPasswordAction(form(PASSWORD))).toEqual({ ok: true })
    expect(m.updateMany).toHaveBeenCalledTimes(1)
    const arg = m.updateMany.mock.calls[0][0]
    expect(arg.where).toEqual({ id: 'u1', password: null })
    expect(arg.data.password).not.toBe(PASSWORD)
    expect(await bcrypt.compare(PASSWORD, arg.data.password)).toBe(true)
    expect(bcrypt.getRounds(arg.data.password)).toBe(12)
  })

  it('mot de passe déjà défini (count 0) : erreur', async () => {
    m.updateMany.mockResolvedValue({ count: 0 })
    expect(await setPasswordAction(form(PASSWORD))).toEqual({
      error: 'Un mot de passe est déjà défini pour ce compte.',
    })
  })

  it('trop court', async () => {
    expect(await setPasswordAction(form('short'))).toEqual({
      error: 'Le mot de passe doit contenir au moins 8 caractères.',
    })
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('trop long (72 max)', async () => {
    expect(await setPasswordAction(form('a'.repeat(73)))).toEqual({
      error: 'Le mot de passe ne doit pas dépasser 72 caractères.',
    })
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('confirmation différente', async () => {
    expect(await setPasswordAction(form(PASSWORD, PASSWORD + 'x'))).toEqual({
      error: 'Les mots de passe ne correspondent pas.',
    })
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('vendeur en attente : la redirection de la garde se propage', async () => {
    m.checkVendorAccess.mockRejectedValue(new Error('NEXT_REDIRECT'))
    await expect(setPasswordAction(form(PASSWORD))).rejects.toThrow('NEXT_REDIRECT')
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('erreur inattendue : message générique, mot de passe absent du journal', async () => {
    m.updateMany.mockRejectedValue(new Error('db down'))
    expect(await setPasswordAction(form(PASSWORD))).toEqual({
      error: 'Service temporairement indisponible. Réessayez.',
    })
    expect(m.logError).toHaveBeenCalled()
    const logged = JSON.stringify([m.logError, m.logWarn, m.logInfo].map((f) => f.mock.calls))
    expect(logged).not.toContain(PASSWORD)
  })
})

describe('setPasswordAction — session partenaire (code e-mail exigé)', () => {
  it('sans code → erreur, aucune vérification ni écriture', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    expect(await setPasswordAction(form(PASSWORD))).toEqual({
      error: 'Saisissez le code à 6 chiffres reçu par e-mail.',
    })
    expect(m.verifyCode).not.toHaveBeenCalled()
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('mauvais code → erreur, aucune écriture', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    m.verifyCode.mockResolvedValue({ ok: false, code: 'invalid_code' })
    expect(await setPasswordAction(form(PASSWORD, PASSWORD, '000000'))).toEqual({ error: 'Code incorrect.' })
    expect(m.verifyCode).toHaveBeenCalledWith('u1', '000000')
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('code expiré ou essais épuisés → message dédié, aucune écriture', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    m.verifyCode.mockResolvedValueOnce({ ok: false, code: 'expired_code' })
    expect(await setPasswordAction(form(PASSWORD, PASSWORD, '123456'))).toEqual({
      error: 'Code expiré, demandez-en un nouveau.',
    })
    m.verifyCode.mockResolvedValueOnce({ ok: false, code: 'too_many_attempts' })
    expect(await setPasswordAction(form(PASSWORD, PASSWORD, '123456'))).toEqual({
      error: 'Trop d’essais. Demandez un nouveau code.',
    })
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('mot de passe invalide → refusé avant toute vérification (aucun essai consommé)', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    await setPasswordAction(form('short', 'short', '123456'))
    expect(m.verifyCode).not.toHaveBeenCalled()
  })

  it('bon code → vérifié avant le hachage, mot de passe posé et colonnes du code effacées dans le même updateMany', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    expect(await setPasswordAction(form(PASSWORD, PASSWORD, '123456'))).toEqual({ ok: true })
    expect(m.verifyCode).toHaveBeenCalledWith('u1', '123456')
    expect(m.verifyCode.mock.invocationCallOrder[0]).toBeLessThan(m.updateMany.mock.invocationCallOrder[0])
    expect(m.updateMany).toHaveBeenCalledTimes(1)
    const arg = m.updateMany.mock.calls[0][0]
    expect(arg.where).toEqual({ id: 'u1', password: null })
    expect(arg.data).toMatchObject({
      passwordSetupCodeHash: null, passwordSetupCodeExpiresAt: null, passwordSetupCodeAttempts: 0,
    })
    expect(await bcrypt.compare(PASSWORD, arg.data.password)).toBe(true)
  })

  it('session mot de passe : aucun code demandé (comportement inchangé)', async () => {
    m.getSessionServer.mockResolvedValue({ user: { id: 'u1', authMethod: 'password' } })
    expect(await setPasswordAction(form(PASSWORD))).toEqual({ ok: true })
    expect(m.verifyCode).not.toHaveBeenCalled()
  })
})

describe('sendPasswordCodeAction', () => {
  it('session partenaire → envoie le code au compte de la session (IP du client)', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    expect(await sendPasswordCodeAction()).toEqual({ ok: true })
    expect(m.checkVendorAccess).toHaveBeenCalled()
    expect(m.sendCode).toHaveBeenCalledWith('u1', '203.0.113.5')
  })

  it('limite atteinte / envoi impossible → message', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    m.sendCode.mockResolvedValueOnce({ ok: false, code: 'rate_limited' })
    expect(await sendPasswordCodeAction()).toEqual({ error: 'Trop de demandes de code, réessayez dans quelques minutes.' })
    m.sendCode.mockResolvedValueOnce({ ok: false, code: 'send_failed' })
    expect(await sendPasswordCodeAction()).toEqual({ error: 'L’e-mail n’a pas pu être envoyé. Réessayez.' })
  })

  it('session mot de passe → aucun envoi', async () => {
    m.getSessionServer.mockResolvedValue({ user: { id: 'u1', authMethod: 'password' } })
    expect(await sendPasswordCodeAction()).toEqual({ error: 'Aucun code n’est nécessaire pour ce compte.' })
    expect(m.sendCode).not.toHaveBeenCalled()
  })

  it('erreur inattendue → message générique', async () => {
    m.getSessionServer.mockResolvedValue(partnerSession)
    m.sendCode.mockRejectedValue(new Error('db down'))
    expect(await sendPasswordCodeAction()).toEqual({ error: 'Service temporairement indisponible. Réessayez.' })
    expect(m.logError).toHaveBeenCalled()
  })
})
