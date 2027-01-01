import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  headers: vi.fn(),
  redirect: vi.fn(),
  authorizeConnectRequest: vi.fn(),
  denyConnectRequest: vi.fn(),
  sendEmailCode: vi.fn(),
  verifyEmailCode: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ auth: m.auth }))
vi.mock('next/headers', () => ({ headers: m.headers }))
vi.mock('next/navigation', () => ({ redirect: m.redirect }))
vi.mock('@/lib/logger', () => ({ log: { error: m.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/partners/authorization', () => ({
  authorizeConnectRequest: m.authorizeConnectRequest,
  denyConnectRequest: m.denyConnectRequest,
}))
vi.mock('@/lib/partners/email-code', () => ({
  sendEmailCode: m.sendEmailCode,
  verifyEmailCode: m.verifyEmailCode,
}))

import { authorizeAction, denyAction, sendCodeAction, verifyCodeAction } from '@/app/connect/authorize/actions'

const TOKEN = 'fmr_secrettoken123'
const SESSION = { user: { id: 'u1' } }
const GENERIC = 'Service temporairement indisponible. Réessayez.'

beforeEach(() => {
  vi.clearAllMocks()
  m.auth.mockResolvedValue(SESSION)
  m.headers.mockResolvedValue(new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }))
})

describe('authorizeAction', () => {
  it('délègue avec jeton, session et IP et renvoie redirectTo', async () => {
    m.authorizeConnectRequest.mockResolvedValue({ ok: true, redirectTo: 'https://p.test/cb?code=x' })
    expect(await authorizeAction(TOKEN)).toEqual({ redirectTo: 'https://p.test/cb?code=x' })
    expect(m.authorizeConnectRequest).toHaveBeenCalledWith(TOKEN, SESSION, '1.2.3.4', null)
  })

  it('transmet la version des conditions acceptée', async () => {
    m.authorizeConnectRequest.mockResolvedValue({ ok: true, redirectTo: 'u' })
    await authorizeAction(TOKEN, '2027-01-01')
    expect(m.authorizeConnectRequest).toHaveBeenLastCalledWith(TOKEN, SESSION, '1.2.3.4', '2027-01-01')
  })

  it('IP : x-real-ip puis null', async () => {
    m.authorizeConnectRequest.mockResolvedValue({ ok: true, redirectTo: 'u' })
    m.headers.mockResolvedValue(new Headers({ 'x-real-ip': '9.9.9.9' }))
    await authorizeAction(TOKEN)
    expect(m.authorizeConnectRequest).toHaveBeenLastCalledWith(TOKEN, SESSION, '9.9.9.9', null)
    m.headers.mockResolvedValue(new Headers())
    await authorizeAction(TOKEN)
    expect(m.authorizeConnectRequest).toHaveBeenLastCalledWith(TOKEN, SESSION, null, null)
  })

  it.each([
    ['identity_required', "Confirmez votre identité avant d’autoriser."],
    ['admin_account', 'Un compte administrateur ne peut pas être lié à une plateforme.'],
    ['external_vendor_already_linked', 'Ce compte vendeur de la plateforme est déjà lié à une autre boutique Flowmerce.'],
    ['vendor_already_linked', 'Votre compte Flowmerce est déjà relié à une autre boutique de cette plateforme. Déconnectez-la d’abord depuis l’application Flowmerce de cette autre boutique, ou dans Flowmerce, page « Applications ». Puis réessayez.'],
    ['terms_required', 'Lisez et acceptez les conditions d’utilisation pour autoriser. Si la case n’est pas affichée, rechargez la page.'],
    ['rate_limited', 'Trop de tentatives, réessayez dans quelques minutes.'],
    ['invalid_request', "Cette demande n’est plus valide."],
  ])('code %s -> message français', async (code, error) => {
    m.authorizeConnectRequest.mockResolvedValue({ ok: false, code })
    expect(await authorizeAction(TOKEN)).toEqual({ error })
  })

  it('erreur inattendue : message générique, jeton absent du journal', async () => {
    m.authorizeConnectRequest.mockRejectedValue(new Error('db down'))
    expect(await authorizeAction(TOKEN)).toEqual({ error: GENERIC })
    expect(m.logError).toHaveBeenCalled()
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain(TOKEN)
  })
})

describe('denyAction', () => {
  it('délègue (jeton, IP, session)', async () => {
    m.denyConnectRequest.mockResolvedValue({ ok: true, redirectTo: 'https://p.test/cb?error=access_denied' })
    expect(await denyAction(TOKEN)).toEqual({ redirectTo: 'https://p.test/cb?error=access_denied' })
    expect(m.denyConnectRequest).toHaveBeenCalledWith(TOKEN, '1.2.3.4', SESSION)
  })
  it('invalid_request -> message de refus', async () => {
    m.denyConnectRequest.mockResolvedValue({ ok: false, code: 'invalid_request' })
    expect(await denyAction(TOKEN)).toEqual({ error: 'Impossible de traiter le refus pour le moment. Réessayez.' })
  })
  it('erreur inattendue', async () => {
    m.denyConnectRequest.mockRejectedValue(new Error('x'))
    expect(await denyAction(TOKEN)).toEqual({ error: GENERIC })
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain(TOKEN)
  })
})

describe('sendCodeAction', () => {
  it('délègue (jeton, IP)', async () => {
    m.sendEmailCode.mockResolvedValue({ ok: true })
    expect(await sendCodeAction(TOKEN)).toEqual({ ok: true })
    expect(m.sendEmailCode).toHaveBeenCalledWith(TOKEN, '1.2.3.4')
  })
  it.each([
    ['invalid_request', "Cette demande n’est plus valide."],
    ['terms_required', 'Lisez et acceptez les conditions d’utilisation pour autoriser. Si la case n’est pas affichée, rechargez la page.'],
    ['rate_limited', 'Trop de tentatives, réessayez dans quelques minutes.'],
    ['not_applicable', "Le code par email n’est pas disponible pour ce compte."],
    ['send_failed', "L’email n’a pas pu être envoyé. Réessayez."],
  ])('code %s', async (code, error) => {
    m.sendEmailCode.mockResolvedValue({ ok: false, code })
    expect(await sendCodeAction(TOKEN)).toEqual({ error })
  })
  it('erreur inattendue', async () => {
    m.sendEmailCode.mockRejectedValue(new Error('x'))
    expect(await sendCodeAction(TOKEN)).toEqual({ error: GENERIC })
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain(TOKEN)
  })
})

describe('verifyCodeAction', () => {
  it('délègue (jeton, code, IP)', async () => {
    m.verifyEmailCode.mockResolvedValue({ ok: true })
    expect(await verifyCodeAction(TOKEN, '123456')).toEqual({ ok: true })
    expect(m.verifyEmailCode).toHaveBeenCalledWith(TOKEN, '123456', '1.2.3.4')
  })
  it.each([
    ['invalid_request', "Cette demande n’est plus valide."],
    ['invalid_code', 'Code incorrect.'],
    ['expired_code', 'Code expiré, demandez-en un nouveau.'],
    ['too_many_attempts', "Trop d’essais. Demandez un nouveau code plus tard."],
  ])('code %s', async (code, error) => {
    m.verifyEmailCode.mockResolvedValue({ ok: false, code })
    expect(await verifyCodeAction(TOKEN, '000000')).toEqual({ error })
  })
  it('erreur inattendue : ni jeton ni code dans le journal', async () => {
    m.verifyEmailCode.mockRejectedValue(new Error('x'))
    expect(await verifyCodeAction(TOKEN, '654321')).toEqual({ error: GENERIC })
    const logged = JSON.stringify(m.logError.mock.calls)
    expect(logged).not.toContain(TOKEN)
    expect(logged).not.toContain('654321')
  })
})

it('aucune action ne redirige côté serveur', async () => {
  m.authorizeConnectRequest.mockResolvedValue({ ok: true, redirectTo: 'u' })
  m.denyConnectRequest.mockResolvedValue({ ok: true, redirectTo: 'u' })
  m.sendEmailCode.mockResolvedValue({ ok: true })
  m.verifyEmailCode.mockResolvedValue({ ok: true })
  await authorizeAction(TOKEN)
  await denyAction(TOKEN)
  await sendCodeAction(TOKEN)
  await verifyCodeAction(TOKEN, '123456')
  expect(m.redirect).not.toHaveBeenCalled()
})
