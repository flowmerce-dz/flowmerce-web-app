import { describe, it, expect, beforeEach, vi } from 'vitest'

const m = vi.hoisted(() => ({
  prisma: {
    partnerApp:           { findUnique: vi.fn(), update: vi.fn() },
    partnerAccount:       { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    partnerAccountInvite: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    partnerPortalSession: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
    partnerSecretCode:    { create: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    $transaction:         vi.fn(),
  },
  sendMail:  vi.fn(),
  rateLimit: vi.fn(),
  audit:     vi.fn(),
  compare:   vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.flowmerce.dz' } }))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: m.rateLimit }))
vi.mock('@/lib/partners/audit', () => ({ recordAudit: m.audit }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: m.sendMail,
}))
// bcrypt réel trop lent pour la suite : même contrat, calcul instantané.
vi.mock('bcryptjs', () => ({
  default: { hash: async (pw: string) => `h:${pw}`, compare: m.compare },
}))

import { hashToken } from '@/lib/partners/crypto'
import {
  activateAccount,
  generateSecretWithCode,
  invitePartner,
  loginPartner,
  readPortalSession,
  sendSecretCode,
  type PortalSession,
} from '@/lib/partners/portal'

const INVITE = `fpi_${'A'.repeat(43)}`
const future = () => new Date(Date.now() + 60_000)
const past = () => new Date(Date.now() - 1)

const session = (over: Partial<PortalSession['partner']> = {}): PortalSession => ({
  accountId: 'acc-1',
  email: 'dev@sites.dz',
  partner: { id: 'p1', name: 'Flowmerce Sites', clientId: 'fmc_x', status: 'APPROVED', redirectUris: [], secretSetAt: null, website: null, ...over },
})

beforeEach(() => {
  vi.clearAllMocks()
  m.rateLimit.mockResolvedValue(true)
  m.sendMail.mockResolvedValue({})
  m.compare.mockImplementation(async (pw: string, h: string) => h === `h:${pw}`)
  m.prisma.$transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops))
  m.prisma.partnerAccountInvite.updateMany.mockResolvedValue({ count: 1 })
  m.prisma.partnerSecretCode.updateMany.mockResolvedValue({ count: 1 })
  m.prisma.partnerPortalSession.create.mockResolvedValue({})
})

describe('invitation (admin)', () => {
  beforeEach(() => {
    m.prisma.partnerApp.findUnique.mockResolvedValue({ id: 'p1', name: 'Flowmerce Sites', contactEmail: 'Dev@Sites.dz', account: null })
    m.prisma.partnerAccount.findUnique.mockResolvedValue(null)
    m.prisma.partnerAccount.create.mockResolvedValue({ id: 'acc-1' })
  })

  it('crée l’espace, annule les invitations précédentes, lien avec le jeton après « # », 72 h', async () => {
    expect(await invitePartner('p1', 'admin-1')).toEqual({ ok: true, email: 'dev@sites.dz' })

    expect(m.prisma.partnerAccount.create).toHaveBeenCalledWith({ data: { partnerAppId: 'p1', email: 'dev@sites.dz' } })
    expect(m.prisma.partnerAccountInvite.updateMany).toHaveBeenCalledWith({ where: { accountId: 'acc-1', usedAt: null }, data: { usedAt: expect.any(Date) } })

    const mail = m.sendMail.mock.calls[0][0]
    const link = mail.text.match(/https:\/\/app\.flowmerce\.dz\/espace-partenaire\/activation#(fpi_[A-Za-z0-9_-]{43})/)
    expect(link).not.toBeNull()
    const created = m.prisma.partnerAccountInvite.create.mock.calls[0][0].data
    expect(created.tokenHash).toBe(hashToken(link![1]))
    expect(created.expiresAt.getTime() - Date.now()).toBeGreaterThan(71 * 3_600_000)
    // Jamais de secret dans l'invitation.
    expect(mail.text).not.toMatch(/fms_/)
  })

  it('adresse déjà utilisée par l’espace d’une autre plateforme : refusé', async () => {
    m.prisma.partnerAccount.findUnique.mockResolvedValue({ id: 'other' })
    expect(await invitePartner('p1', 'admin-1')).toEqual({ ok: false, code: 'email_taken' })
    expect(m.sendMail).not.toHaveBeenCalled()
  })
})

describe('activation', () => {
  const invite = (over = {}) => ({ id: 'inv-1', accountId: 'acc-1', tokenHash: hashToken(INVITE), expiresAt: future(), usedAt: null, ...over })

  it('mot de passe enregistré haché, sessions précédentes fermées, nouvelle session', async () => {
    m.prisma.partnerAccountInvite.findUnique.mockResolvedValue(invite())
    m.prisma.partnerAccount.update.mockResolvedValue({ id: 'acc-1', partnerAppId: 'p1' })

    const r = await activateAccount(INVITE, 'une phrase de passe sûre', '1.2.3.4')
    expect(r).toMatchObject({ ok: true, sessionToken: expect.stringMatching(/^fpp_/) })
    expect(m.prisma.partnerAccount.update.mock.calls[0][0].data).toMatchObject({ passwordHash: 'h:une phrase de passe sûre', activatedAt: expect.any(Date) })
    expect(m.prisma.partnerPortalSession.deleteMany).toHaveBeenCalledWith({ where: { accountId: 'acc-1' } })
    const stored = m.prisma.partnerPortalSession.create.mock.calls[0][0].data
    expect(stored.tokenHash).toBe(hashToken((r as { sessionToken: string }).sessionToken))
  })

  it('lien utilisé, expiré, inconnu ou déjà consommé en parallèle : invalide', async () => {
    m.prisma.partnerAccountInvite.findUnique.mockResolvedValueOnce(invite({ usedAt: new Date() }))
    expect(await activateAccount(INVITE, 'une phrase de passe sûre', null)).toEqual({ ok: false, code: 'invalid_link' })
    m.prisma.partnerAccountInvite.findUnique.mockResolvedValueOnce(invite({ expiresAt: past() }))
    expect(await activateAccount(INVITE, 'une phrase de passe sûre', null)).toEqual({ ok: false, code: 'invalid_link' })
    m.prisma.partnerAccountInvite.findUnique.mockResolvedValueOnce(null)
    expect(await activateAccount(INVITE, 'une phrase de passe sûre', null)).toEqual({ ok: false, code: 'invalid_link' })
    m.prisma.partnerAccountInvite.findUnique.mockResolvedValueOnce(invite())
    m.prisma.partnerAccountInvite.updateMany.mockResolvedValueOnce({ count: 0 })
    expect(await activateAccount(INVITE, 'une phrase de passe sûre', null)).toEqual({ ok: false, code: 'invalid_link' })
    expect(m.prisma.partnerAccount.update).not.toHaveBeenCalled()
  })

  it('mot de passe de moins de 12 caractères ou jeton mal formé : refusé sans lecture', async () => {
    expect(await activateAccount(INVITE, 'court', null)).toEqual({ ok: false, code: 'weak_password' })
    expect(await activateAccount('fpi_abc', 'une phrase de passe sûre', null)).toEqual({ ok: false, code: 'invalid_link' })
    expect(m.prisma.partnerAccountInvite.findUnique).not.toHaveBeenCalled()
  })
})

describe('connexion', () => {
  it('adresse inconnue et mauvais mot de passe : même réponse, bcrypt toujours exécuté', async () => {
    m.prisma.partnerAccount.findUnique.mockResolvedValueOnce(null)
    expect(await loginPartner('x@y.dz', 'peu importe', null)).toEqual({ ok: false, code: 'invalid' })
    m.prisma.partnerAccount.findUnique.mockResolvedValueOnce({ id: 'acc-1', partnerAppId: 'p1', passwordHash: 'h:bon mot de passe' })
    expect(await loginPartner('dev@sites.dz', 'mauvais', null)).toEqual({ ok: false, code: 'invalid' })
    expect(m.compare).toHaveBeenCalledTimes(2)
    expect(m.prisma.partnerPortalSession.create).not.toHaveBeenCalled()
  })

  it('compte pas encore activé (aucun mot de passe) : refusé', async () => {
    m.prisma.partnerAccount.findUnique.mockResolvedValue({ id: 'acc-1', partnerAppId: 'p1', passwordHash: null })
    expect(await loginPartner('dev@sites.dz', 'nimporte', null)).toEqual({ ok: false, code: 'invalid' })
  })

  it('succès : session créée ; quotas par IP et par e-mail', async () => {
    m.prisma.partnerAccount.findUnique.mockResolvedValue({ id: 'acc-1', partnerAppId: 'p1', passwordHash: 'h:bon mot de passe' })
    expect(await loginPartner(' Dev@Sites.dz ', 'bon mot de passe', '1.2.3.4')).toMatchObject({ ok: true })
    expect(m.rateLimit.mock.calls.map((c) => c[0])).toEqual([
      'partner-portal:login:ip:1.2.3.4', 'partner-portal:login:email:dev@sites.dz',
    ])
    m.rateLimit.mockResolvedValueOnce(false)
    expect(await loginPartner('dev@sites.dz', 'bon mot de passe', '1.2.3.4')).toEqual({ ok: false, code: 'rate_limited' })
  })
})

describe('session', () => {
  const raw = `fpp_${'B'.repeat(43)}`
  const row = (over = {}) => ({
    expiresAt: future(),
    account: { id: 'acc-1', email: 'dev@sites.dz', activatedAt: new Date(), partnerApp: session().partner },
    ...over,
  })

  it('lue par l’empreinte du jeton ; expirée ou compte non activé : aucune session', async () => {
    m.prisma.partnerPortalSession.findUnique.mockResolvedValueOnce(row())
    expect(await readPortalSession(raw)).toMatchObject({ accountId: 'acc-1', partner: { id: 'p1' } })
    expect(m.prisma.partnerPortalSession.findUnique.mock.calls[0][0].where).toEqual({ tokenHash: hashToken(raw) })

    m.prisma.partnerPortalSession.findUnique.mockResolvedValueOnce(row({ expiresAt: past() }))
    expect(await readPortalSession(raw)).toBeNull()
    m.prisma.partnerPortalSession.findUnique.mockResolvedValueOnce(row({ account: { ...row().account, activatedAt: null } }))
    expect(await readPortalSession(raw)).toBeNull()
    expect(await readPortalSession('n’importe quoi')).toBeNull()
  })
})

describe('génération du secret', () => {
  it('code envoyé par e-mail, stocké haché seulement', async () => {
    expect(await sendSecretCode(session())).toEqual({ ok: true })
    const code = m.sendMail.mock.calls[0][0].subject.match(/(\d{6})$/)[1]
    const stored = m.prisma.partnerSecretCode.create.mock.calls[0][0].data
    expect(stored.codeHash).not.toContain(code)
    expect(stored.codeHash).toBe(hashToken(`partner-secret:${stored.id}:${code}`))
  })

  it('plateforme suspendue : ni code, ni secret', async () => {
    expect(await sendSecretCode(session({ status: 'SUSPENDED' }))).toEqual({ ok: false, code: 'suspended' })
    expect(await generateSecretWithCode(session({ status: 'SUSPENDED' }), '123456')).toEqual({ ok: false, code: 'suspended' })
    expect(m.sendMail).not.toHaveBeenCalled()
    expect(m.prisma.partnerApp.update).not.toHaveBeenCalled()
  })

  it('bon code : nouveau secret renvoyé une fois, seule son empreinte est stockée, alerte e-mail', async () => {
    m.prisma.partnerSecretCode.findFirst.mockResolvedValue({
      id: 'c1', accountId: 'acc-1', codeHash: hashToken('partner-secret:c1:123456'), expiresAt: future(), attempts: 0, usedAt: null,
    })
    const r = await generateSecretWithCode(session(), '123 456')
    expect(r).toMatchObject({ ok: true, clientId: 'fmc_x', clientSecret: expect.stringMatching(/^fms_/) })
    const secret = (r as { clientSecret: string }).clientSecret
    expect(m.prisma.partnerApp.update).toHaveBeenCalledWith({
      where: { id: 'p1' }, data: { secretHash: hashToken(secret), secretSetAt: expect.any(Date) },
    })
    const alert = m.sendMail.mock.calls[0][0]
    expect(alert.text).toContain('Flowmerce Sites')
    expect(alert.text).not.toContain(secret)
    expect(JSON.stringify(m.audit.mock.calls)).not.toContain(secret)
  })

  it('mauvais code : essai compté ; 5 essais ou code expiré : refusé sans générer', async () => {
    m.prisma.partnerSecretCode.findFirst.mockResolvedValueOnce({
      id: 'c1', codeHash: hashToken('partner-secret:c1:123456'), expiresAt: future(), attempts: 0, usedAt: null,
    })
    expect(await generateSecretWithCode(session(), '000000')).toEqual({ ok: false, code: 'invalid_code' })
    expect(m.prisma.partnerSecretCode.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { attempts: { increment: 1 } } })

    m.prisma.partnerSecretCode.findFirst.mockResolvedValueOnce({
      id: 'c1', codeHash: hashToken('partner-secret:c1:123456'), expiresAt: future(), attempts: 5, usedAt: null,
    })
    expect(await generateSecretWithCode(session(), '123456')).toEqual({ ok: false, code: 'too_many_attempts' })

    m.prisma.partnerSecretCode.findFirst.mockResolvedValueOnce({
      id: 'c1', codeHash: hashToken('partner-secret:c1:123456'), expiresAt: past(), attempts: 0, usedAt: null,
    })
    expect(await generateSecretWithCode(session(), '123456')).toEqual({ ok: false, code: 'expired' })
    expect(m.prisma.partnerApp.update).not.toHaveBeenCalled()
  })
})
