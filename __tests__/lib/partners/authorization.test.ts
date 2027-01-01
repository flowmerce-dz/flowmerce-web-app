import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Session } from 'next-auth'

const h = vi.hoisted(() => {
  const tx = {
    partnerConnectRequest: { updateMany: vi.fn() },
    user:                  { create: vi.fn(), findFirst: vi.fn() },
    partnerLink:           { findUnique: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    partnerAuthCode:       { create: vi.fn(), deleteMany: vi.fn() },
  }
  return {
    tx,
    reqFind:        vi.fn(),
    reqUpdateMany:  vi.fn(),
    reqUpdate:      vi.fn(),
    userFind:       vi.fn(),
    userFindMany:   vi.fn(),
    userCreate:     vi.fn(),
    linkFindFirst:  vi.fn(),
    linkByExternal: vi.fn(),
    linkByVendor:   vi.fn(),
    auditCreate:    vi.fn(),
    transaction:    vi.fn(),
    rateLimit:      vi.fn(),
    sendMail:       vi.fn(),
    hasAccepted:    vi.fn(),
    recordTerms:    vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerConnectRequest: { findUnique: h.reqFind, updateMany: h.reqUpdateMany, update: h.reqUpdate },
    user:                  { findUnique: h.userFind, findMany: h.userFindMany, create: h.userCreate },
    partnerLink:           { findFirst: h.linkFindFirst },
    partnerAuditEvent:     { create: h.auditCreate },
    $transaction:          h.transaction,
  },
}))
vi.mock('@/lib/services/vendor-terms', () => ({
  hasAcceptedTerms:      (...a: unknown[]) => h.hasAccepted(...a),
  recordTermsAcceptance: (...a: unknown[]) => h.recordTerms(...a),
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/partners/mail', () => ({ sendPartnerEmail: (...a: unknown[]) => h.sendMail(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import {
  getAuthorizeView,
  authorizeConnectRequest,
  denyConnectRequest,
} from '@/lib/partners/authorization'
import { hashToken } from '@/lib/partners/crypto'
import { TERMS_VERSION } from '@/lib/terms'

const TOKEN = 'fmr_request-token'
const IP = '203.0.113.7'
const STATE = 'état/avec&caractères=spéciaux'
const FUTURE = () => new Date(Date.now() + 300_000)

const partnerApp = (over: Record<string, unknown> = {}) => ({
  id: 'p1', name: 'Boutique Partenaire', logoUrl: 'https://cdn.example/logo.png', website: null,
  clientId: 'fmc_x', secretHash: 'h', redirectUris: [],
  status: 'APPROVED', createdAt: new Date(), updatedAt: new Date(), ...over,
})

const request = (over: Record<string, unknown> = {}) => ({
  id: 'req1', partnerAppId: 'p1', tokenHash: hashToken(TOKEN),
  email: 'ahmed@exemple.com', name: 'Ahmed Benali', phone: '0555 12 34 56', shopName: 'Caba Store',
  externalVendorId: 'ext-1', redirectUri: 'https://shop.example/cb?lang=fr', state: STATE,
  codeChallenge: 'A'.repeat(43), expiresAt: FUTURE(), usedAt: null,
  emailCodeHash: null, emailCodeExpiresAt: null, emailCodeAttempts: 0, emailVerifiedUserId: null,
  // Adresse déclarée confirmée par code (création de compte) ; null = non confirmée.
  emailVerifiedAt: new Date(),
  createdAt: new Date(), partnerApp: partnerApp(), ...over,
})

const session = (over: Record<string, unknown> = {}): Session => ({
  user: {
    id: 'u-session', email: 'session@exemple.com', name: 'S', role: 'VENDOR',
    // Valeur volontairement fausse : le service doit relire le vendeur en base.
    vendorId: 'forged-vendor', vendorStatus: 'APPROVED',
    authMethod: 'password', partnerAppId: null, partnerLinkId: null, ...over,
  },
  expires: new Date(Date.now() + 3_600_000).toISOString(),
})

const dbUser = (over: Record<string, unknown> = {}) => ({
  id: 'u1', email: 'ahmed@exemple.com', password: 'bcrypt-hash', name: 'Ahmed', role: 'VENDOR',
  vendor: { id: 'v1' }, ...over,
})

function setupTx() {
  h.transaction.mockImplementation(async (fn: (tx: typeof h.tx) => unknown) => fn(h.tx))
  h.tx.partnerConnectRequest.updateMany.mockResolvedValue({ count: 1 })
  // Deux lectures : par boutique (lien d'un autre vendeur ?), puis par vendeur (lien créé ou retrouvé).
  h.tx.partnerLink.findUnique.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
    where.partnerAppId_vendorId ? h.linkByVendor() : h.linkByExternal())
  h.linkByExternal.mockReturnValue(null)
  h.linkByVendor.mockReturnValue({ id: 'link1' })
  h.tx.partnerLink.createMany.mockResolvedValue({ count: 1 })
  h.tx.partnerAuthCode.deleteMany.mockResolvedValue({ count: 0 })
  h.tx.partnerLink.updateMany.mockResolvedValue({ count: 1 })
  h.tx.partnerLink.deleteMany.mockResolvedValue({ count: 1 })
  h.tx.partnerAuthCode.create.mockResolvedValue({ id: 'ac1' })
  h.tx.user.create.mockResolvedValue({ id: 'u-new', vendor: { id: 'v-new' } })
  h.tx.user.findFirst.mockResolvedValue(null)
}

function writeMocks() {
  return [
    h.reqUpdateMany, h.reqUpdate, h.userCreate, h.auditCreate, h.transaction,
    h.tx.partnerConnectRequest.updateMany, h.tx.user.create, h.tx.partnerLink.deleteMany,
    h.tx.partnerLink.createMany, h.tx.partnerLink.updateMany, h.tx.partnerAuthCode.create, h.tx.partnerAuthCode.deleteMany, h.sendMail, h.rateLimit,
  ]
}

const auditActions = () => h.auditCreate.mock.calls.map((c) => c[0].data.action)
const auditOf = (action: string) => h.auditCreate.mock.calls.find((c) => c[0].data.action === action)?.[0].data

beforeEach(() => {
  vi.clearAllMocks()
  h.reqFind.mockResolvedValue(request())
  h.userFind.mockResolvedValue(null)
  h.userFindMany.mockResolvedValue([])
  h.linkFindFirst.mockResolvedValue(null)
  h.auditCreate.mockResolvedValue({})
  h.rateLimit.mockResolvedValue(true)
  h.hasAccepted.mockResolvedValue(true)
  h.reqUpdateMany.mockResolvedValue({ count: 1 })
  setupTx()
})

// ── Vue (lecture seule) ───────────────────────────────────────────────────────

describe('getAuthorizeView', () => {
  it('demande inconnue, utilisée, expirée ou partenaire non validé → invalid', async () => {
    h.reqFind.mockResolvedValueOnce(null)
    expect(await getAuthorizeView(TOKEN, null)).toEqual({ kind: 'invalid' })
    h.reqFind.mockResolvedValueOnce(request({ usedAt: new Date() }))
    expect(await getAuthorizeView(TOKEN, null)).toEqual({ kind: 'invalid' })
    h.reqFind.mockResolvedValueOnce(request({ expiresAt: new Date(Date.now() - 1) }))
    expect(await getAuthorizeView(TOKEN, null)).toEqual({ kind: 'invalid' })
    h.reqFind.mockResolvedValueOnce(request({ partnerApp: partnerApp({ status: 'SUSPENDED' }) }))
    expect(await getAuthorizeView(TOKEN, session())).toEqual({ kind: 'invalid' })
    expect(h.reqFind).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash: hashToken(TOKEN) } }))
  })

  it('session vendeur → link-session (vendeur relu en base par userId)', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', email: 'session@exemple.com', vendor: { id: 'v-session' } }))
    const view = await getAuthorizeView(TOKEN, session())
    expect(view).toMatchObject({ kind: 'link-session', sessionEmail: 'session@exemple.com', linked: 'none' })
    expect(h.userFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u-session' } }))
    expect(h.linkFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { partnerAppId: 'p1', vendorId: 'v-session', status: 'ACTIVE' },
    }))
  })

  it.each([
    ['la même boutique', 'ext-1', 'same'],
    ['une autre boutique (sera refusée)', 'ext-autre', 'other'],
  ])('session vendeur déjà lié à %s → linked', async (_label, externalVendorId, linked) => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    h.linkFindFirst.mockResolvedValue({ externalVendorId })
    expect(await getAuthorizeView(TOKEN, session())).toMatchObject({ kind: 'link-session', linked })
    expect(h.linkFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { partnerAppId: 'p1', vendorId: 'v-session', status: 'ACTIVE' },
    }))
  })

  it('session ADMIN (même avec profil vendeur) → session-not-linkable/admin', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', role: 'ADMIN', vendor: { id: 'v-admin' } }))
    expect(await getAuthorizeView(TOKEN, session({ role: 'VENDOR' })))
      .toMatchObject({ kind: 'session-not-linkable', reason: 'admin' })
  })

  it('session sans profil vendeur → session-not-linkable/no-vendor', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: null }))
    expect(await getAuthorizeView(TOKEN, session()))
      .toMatchObject({ kind: 'session-not-linkable', reason: 'no-vendor' })
  })

  it("session partenaire d'une autre plateforme → session-not-linkable/partner-session (session détenue par le partenaire)", async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    const view = await getAuthorizeView(TOKEN, session({ authMethod: 'partner', partnerAppId: 'p-other', partnerLinkId: 'l-other' }))
    expect(view).toMatchObject({ kind: 'session-not-linkable', reason: 'partner-session', request: { id: 'req1' } })
    for (const m of writeMocks()) expect(m).not.toHaveBeenCalled()
  })

  it('session partenaire de la même plateforme → link-session (ré-autorisation)', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', email: 'session@exemple.com', vendor: { id: 'v-session' } }))
    h.linkFindFirst.mockResolvedValue({ externalVendorId: 'ext-1' })
    expect(await getAuthorizeView(TOKEN, session({ authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'link1' })))
      .toMatchObject({ kind: 'link-session', sessionEmail: 'session@exemple.com', linked: 'same' })
  })

  it('sans session, compte avec mot de passe → login-required', async () => {
    h.userFindMany.mockResolvedValue([dbUser()])
    expect(await getAuthorizeView(TOKEN, null)).toMatchObject({ kind: 'login-required' })
    expect(h.userFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: { equals: 'ahmed@exemple.com', mode: 'insensitive' } }, take: 2,
    }))
  })

  it('sans session, compte sans mot de passe → email-code (codeSent, verified, linked)', async () => {
    h.userFindMany.mockResolvedValue([dbUser({ password: null })])
    expect(await getAuthorizeView(TOKEN, null))
      .toMatchObject({ kind: 'email-code', codeSent: false, verified: false, linked: 'none' })

    h.reqFind.mockResolvedValue(request({
      emailCodeHash: 'hash', emailCodeExpiresAt: FUTURE(), emailVerifiedUserId: 'u1',
    }))
    h.linkFindFirst.mockResolvedValue({ externalVendorId: 'ext-1' })
    expect(await getAuthorizeView(TOKEN, null))
      .toMatchObject({ kind: 'email-code', codeSent: true, verified: true, linked: 'same' })

    h.reqFind.mockResolvedValue(request({
      emailCodeHash: 'hash', emailCodeExpiresAt: new Date(Date.now() - 1), emailVerifiedUserId: 'other',
    }))
    expect(await getAuthorizeView(TOKEN, null))
      .toMatchObject({ kind: 'email-code', codeSent: false, verified: false })
  })

  it('sans session, aucun compte, adresse confirmée → create-account vérifié', async () => {
    expect(await getAuthorizeView(TOKEN, null)).toMatchObject({ kind: 'create-account', verified: true })
  })

  it('sans session, aucun compte, adresse non confirmée → create-account à confirmer par code', async () => {
    h.reqFind.mockResolvedValue(request({ emailVerifiedAt: null }))
    expect(await getAuthorizeView(TOKEN, null))
      .toMatchObject({ kind: 'create-account', codeSent: false, verified: false })
    h.reqFind.mockResolvedValue(request({ emailVerifiedAt: null, emailCodeHash: 'hash', emailCodeExpiresAt: FUTURE() }))
    expect(await getAuthorizeView(TOKEN, null))
      .toMatchObject({ kind: 'create-account', codeSent: true, verified: false })
  })

  it('compte existant en casse différente → retrouvé (login-required / email-code)', async () => {
    h.userFindMany.mockResolvedValue([dbUser({ email: 'Ahmed@Exemple.COM' })])
    expect(await getAuthorizeView(TOKEN, null)).toMatchObject({ kind: 'login-required' })
    h.userFindMany.mockResolvedValue([dbUser({ email: 'Ahmed@Exemple.COM', password: null })])
    expect(await getAuthorizeView(TOKEN, null)).toMatchObject({ kind: 'email-code' })
  })

  it('plusieurs comptes en variantes de casse → login-required (preuve exigée, aucun choix arbitraire)', async () => {
    h.userFindMany.mockResolvedValue([
      dbUser({ id: 'u1', email: 'Ahmed@exemple.com', password: null }),
      dbUser({ id: 'u2', email: 'ahmed@EXEMPLE.com', password: null }),
    ])
    expect(await getAuthorizeView(TOKEN, null)).toMatchObject({ kind: 'login-required' })
  })

  it("n'écrit rien et n'expose ni condensat ni redirect_uri", async () => {
    h.userFindMany.mockResolvedValue([dbUser({ password: null })])
    h.reqFind.mockResolvedValue(request({ emailCodeHash: 'hash', emailCodeExpiresAt: FUTURE() }))
    const view = await getAuthorizeView(TOKEN, null)
    for (const m of writeMocks()) expect(m).not.toHaveBeenCalled()
    const json = JSON.stringify(view)
    expect(json).not.toContain('hash')
    expect(json).not.toContain('tokenHash')
    expect(json).not.toContain('secretHash')
    expect(json).not.toContain('shop.example/cb')
    expect(json).not.toContain(STATE)
    expect(view).toMatchObject({
      request: {
        id: 'req1', email: 'ahmed@exemple.com', name: 'Ahmed Benali', phone: '0555 12 34 56',
        shopName: 'Caba Store', partnerApp: { name: 'Boutique Partenaire', logoUrl: 'https://cdn.example/logo.png' },
      },
    })
  })
})

// ── Autorisation ──────────────────────────────────────────────────────────────

describe('authorizeConnectRequest', () => {
  it('aucun compte → crée User (sans mot de passe, createdVia) + Vendor PENDING, lien et code', async () => {
    const res = await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(h.tx.user.create).toHaveBeenCalledWith(expect.objectContaining({
      data: {
        email: 'ahmed@exemple.com', name: 'Ahmed Benali', password: null, role: 'VENDOR',
        createdViaPartnerAppId: 'p1',
        vendor: { create: {
          companyName: 'Caba Store', phone: '0555 12 34 56', address: null, status: 'PENDING', vendorCategories: [],
        } },
      },
    }))

    const url = new URL(res.redirectTo)
    expect(`${url.origin}${url.pathname}`).toBe('https://shop.example/cb')
    expect(url.searchParams.get('lang')).toBe('fr')
    expect(url.searchParams.get('state')).toBe(STATE)
    const code = url.searchParams.get('code')!
    expect(code).toMatch(/^fma_[A-Za-z0-9_-]{43}$/)

    const codeData = h.tx.partnerAuthCode.create.mock.calls[0][0].data
    expect(codeData).toMatchObject({ codeHash: hashToken(code), connectRequestId: 'req1', linkId: 'link1' })
    expect(JSON.stringify(codeData)).not.toContain(code)
    const ttl = codeData.expiresAt.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(55_000)
    expect(ttl).toBeLessThanOrEqual(60_000)

    expect(h.tx.partnerLink.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ partnerAppId: 'p1', vendorId: 'v-new', externalVendorId: 'ext-1', status: 'REVOKED' })],
      skipDuplicates: true,
    })

    expect(auditActions()).toEqual(['ACCOUNT_CREATED', 'AUTHORIZED'])
    expect(auditOf('ACCOUNT_CREATED')).toMatchObject({ actorType: 'SYSTEM', vendorId: 'v-new', partnerAppId: 'p1', ip: IP })
    expect(auditOf('AUTHORIZED')).toMatchObject({
      actorType: 'VENDOR', actorId: 'u-new', vendorId: 'v-new', linkId: 'link1', partnerAppId: 'p1', ip: IP,
      metadata: { requestId: 'req1', mode: 'created' },
    })
    expect(JSON.stringify(h.auditCreate.mock.calls)).not.toContain(code)
    expect(h.rateLimit).toHaveBeenCalledWith('partners:authorize:req1', 20, 600_000)
  })

  it('aucun compte, adresse non confirmée → identity_required, rien créé ni consommé (pré-appropriation impossible)', async () => {
    h.reqFind.mockResolvedValue(request({ emailVerifiedAt: null }))
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.tx.user.create).not.toHaveBeenCalled()
    expect(h.tx.partnerConnectRequest.updateMany).not.toHaveBeenCalled()
  })

  it('la consommation conditionnelle de la demande précède toute écriture', async () => {
    await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)
    const consume = h.tx.partnerConnectRequest.updateMany.mock
    expect(consume.calls[0][0]).toMatchObject({
      where: { id: 'req1', usedAt: null, expiresAt: { gt: expect.any(Date) } },
      data:  { usedAt: expect.any(Date) },
    })
    const consumeOrder = consume.invocationCallOrder[0]
    expect(consumeOrder).toBeLessThan(h.tx.user.create.mock.invocationCallOrder[0])
    expect(consumeOrder).toBeLessThan(h.tx.partnerLink.createMany.mock.invocationCallOrder[0])
    expect(consumeOrder).toBeLessThan(h.tx.partnerAuthCode.create.mock.invocationCallOrder[0])
  })

  it('refus de liaison automatique : compte existant (mot de passe), sans session → identity_required', async () => {
    h.userFindMany.mockResolvedValue([dbUser()])
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.tx.partnerLink.createMany).not.toHaveBeenCalled()
    expect(h.tx.user.create).not.toHaveBeenCalled()
  })

  it('refus de liaison automatique : compte sans mot de passe, code non vérifié → identity_required', async () => {
    h.userFindMany.mockResolvedValue([dbUser({ password: null })])
    h.reqFind.mockResolvedValue(request({ emailVerifiedUserId: 'someone-else' }))
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('compte existant en casse différente, sans preuve → identity_required, aucune création', async () => {
    h.userFindMany.mockResolvedValue([dbUser({ email: 'Ahmed@Exemple.COM' })])
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    h.userFindMany.mockResolvedValue([dbUser({ email: 'Ahmed@Exemple.COM', password: null })])
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.tx.user.create).not.toHaveBeenCalled()
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('plusieurs comptes en variantes de casse → identity_required, même avec un code vérifié', async () => {
    h.userFindMany.mockResolvedValue([
      dbUser({ id: 'u1', email: 'Ahmed@exemple.com', password: null }),
      dbUser({ id: 'u2', email: 'ahmed@EXEMPLE.com', password: null }),
    ])
    h.reqFind.mockResolvedValue(request({ emailVerifiedUserId: 'u1' }))
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('compte apparu (casse différente) juste avant la création → identity_required et annulation', async () => {
    h.tx.user.findFirst.mockResolvedValue({ id: 'u-race' })
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: { equals: 'ahmed@exemple.com', mode: 'insensitive' } },
    }))
    await expect(h.transaction.mock.results[0].value).rejects.toBeDefined()
    expect(h.tx.user.create).not.toHaveBeenCalled()
    expect(h.tx.partnerAuthCode.create).not.toHaveBeenCalled()
  })

  it('compte sans mot de passe, code vérifié → lie ce compte (mode email)', async () => {
    h.userFindMany.mockResolvedValue([dbUser({ password: null })])
    h.reqFind.mockResolvedValue(request({ emailVerifiedUserId: 'u1' }))
    const res = await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    expect(h.tx.user.create).not.toHaveBeenCalled()
    expect(h.tx.partnerLink.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { partnerAppId_vendorId: { partnerAppId: 'p1', vendorId: 'v1' } },
    }))
    expect(auditOf('AUTHORIZED')).toMatchObject({ actorId: 'u1', vendorId: 'v1', metadata: { requestId: 'req1', mode: 'email' } })
  })

  it('compte ADMIN sans mot de passe désigné par l\'e-mail → admin_account', async () => {
    h.userFindMany.mockResolvedValue([dbUser({ password: null, role: 'ADMIN', vendor: { id: 'v-admin' } })])
    h.reqFind.mockResolvedValue(request({ emailVerifiedUserId: 'u1' }))
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'admin_account' })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('liaison après connexion : session du compte avec mot de passe → lien créé pour ce vendeur', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    const res = await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    expect(h.userFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u-session' } }))
    expect(h.tx.partnerLink.createMany.mock.calls[0][0].data)
      .toMatchObject([{ vendorId: 'v-session', externalVendorId: 'ext-1', status: 'REVOKED' }])
    expect(h.tx.user.create).not.toHaveBeenCalled()
    expect(auditOf('AUTHORIZED')).toMatchObject({ actorId: 'u-session', vendorId: 'v-session', metadata: { mode: 'session' } })
  })

  it("session partenaire d'une autre plateforme → identity_required, rien écrit", async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    expect(await authorizeConnectRequest(TOKEN, session({ authMethod: 'partner', partnerAppId: 'p-other', partnerLinkId: 'l-other' }), IP, TERMS_VERSION))
      .toEqual({ ok: false, code: 'identity_required' })
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.tx.partnerLink.createMany).not.toHaveBeenCalled()
  })

  it('session partenaire de la même plateforme → lien autorisé pour ce vendeur', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    const res = await authorizeConnectRequest(TOKEN, session({ authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'link1' }), IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    expect(h.tx.partnerLink.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { partnerAppId_vendorId: { partnerAppId: 'p1', vendorId: 'v-session' } },
    }))
  })

  it('session ADMIN → admin_account, rien écrit', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', role: 'ADMIN', vendor: { id: 'v-admin' } }))
    expect(await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION)).toEqual({ ok: false, code: 'admin_account' })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('session sans profil vendeur → identity_required', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: null }))
    expect(await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('demande invalide → invalid_request', async () => {
    h.reqFind.mockResolvedValue(null)
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'invalid_request' })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('limite de débit atteinte → rate_limited', async () => {
    h.rateLimit.mockResolvedValue(false)
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'rate_limited' })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('demande déjà consommée (updateMany count 0) → invalid_request, aucun code', async () => {
    h.tx.partnerConnectRequest.updateMany.mockResolvedValue({ count: 0 })
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'invalid_request' })
    expect(h.tx.user.create).not.toHaveBeenCalled()
    expect(h.tx.partnerLink.createMany).not.toHaveBeenCalled()
    expect(h.tx.partnerAuthCode.create).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  it('deux autorisations concurrentes → une seule réussit', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    h.tx.partnerConnectRequest.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    const [a, b] = await Promise.all([
      authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION),
      authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION),
    ])
    expect([a.ok, b.ok].sort()).toEqual([false, true])
    expect([a, b].find((r) => !r.ok)).toEqual({ ok: false, code: 'invalid_request' })
    expect(h.tx.partnerAuthCode.create).toHaveBeenCalledTimes(1)
    expect(auditActions()).toEqual(['AUTHORIZED'])
  })

  it('P2002 à la création du compte → identity_required (levée dans la transaction)', async () => {
    h.tx.user.create.mockRejectedValue(Object.assign(new Error('Unique constraint'), { code: 'P2002' }))
    await expect(authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).resolves.toEqual({ ok: false, code: 'identity_required' })
    // La transaction a été rejetée (annulation, y compris la consommation).
    await expect(h.transaction.mock.results[0].value).rejects.toBeDefined()
    expect(h.tx.partnerAuthCode.create).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  it('autre erreur à la création → propagée', async () => {
    h.tx.user.create.mockRejectedValue(new Error('db down'))
    await expect(authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).rejects.toThrow('db down')
  })

  it('external_vendor_id actif sur un autre vendeur → refus et annulation de la transaction', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    h.linkByExternal.mockReturnValue({ id: 'link-other', vendorId: 'v-other', status: 'ACTIVE' })
    // La suppression conditionnelle (status ≠ ACTIVE) ne trouve rien.
    h.tx.partnerLink.deleteMany.mockResolvedValue({ count: 0 })
    expect(await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION))
      .toEqual({ ok: false, code: 'external_vendor_already_linked' })
    expect(h.tx.partnerLink.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { partnerAppId_externalVendorId: { partnerAppId: 'p1', externalVendorId: 'ext-1' } },
    }))
    // L'erreur est levée DANS la transaction : la consommation est annulée.
    await expect(h.transaction.mock.results[0].value).rejects.toBeDefined()
    expect(h.tx.partnerLink.deleteMany).toHaveBeenCalledWith({ where: { id: 'link-other', status: { not: 'ACTIVE' } } })
    expect(h.tx.partnerLink.createMany).not.toHaveBeenCalled()
    expect(h.tx.partnerAuthCode.create).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  it('external_vendor_id révoqué sur un autre vendeur → supprimé avant la liaison', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    h.linkByExternal.mockReturnValue({ id: 'link-old', vendorId: 'v-other', status: 'REVOKED' })
    const res = await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    expect(h.tx.partnerLink.deleteMany).toHaveBeenCalledWith({ where: { id: 'link-old', status: { not: 'ACTIVE' } } })
    expect(h.tx.partnerLink.deleteMany.mock.invocationCallOrder[0])
      .toBeLessThan(h.tx.partnerLink.createMany.mock.invocationCallOrder[0])
    // Ses codes d'abord : même ordre de verrous que l'échange (pas d'interblocage).
    expect(h.tx.partnerAuthCode.deleteMany).toHaveBeenCalledWith({ where: { linkId: 'link-old' } })
    expect(h.tx.partnerAuthCode.deleteMany.mock.invocationCallOrder[0])
      .toBeLessThan(h.tx.partnerLink.deleteMany.mock.invocationCallOrder[0])
  })

  it("l'autorisation n'active rien : lien créé REVOKED sans revokedAt, statut jamais écrit sur un lien existant", async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    h.linkByExternal.mockReturnValue({ id: 'link1', vendorId: 'v-session', status: 'REVOKED' })
    const res = await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    expect(h.tx.partnerLink.deleteMany).not.toHaveBeenCalled()
    expect(h.tx.partnerLink.createMany.mock.calls[0][0]).toEqual({
      data: [{
        partnerAppId: 'p1', vendorId: 'v-session', externalVendorId: 'ext-1', status: 'REVOKED',
        linkedAt: expect.any(Date), lastAuthorizedAt: expect.any(Date),
      }],
      skipDuplicates: true,
    })
    // Ni statut, ni revokedAt, ni clé : l'échange du code s'en charge.
    expect(h.tx.partnerLink.updateMany.mock.calls[0][0].data).toEqual({
      externalVendorId: 'ext-1', lastAuthorizedAt: expect.any(Date),
    })
  })

  it('boutique demandée au même moment par un autre vendeur (rien créé) → erreur à réessayer, aucun code', async () => {
    h.linkByVendor.mockReturnValue(null)
    await expect(authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).rejects.toThrow('partner link conflict')
    expect(h.tx.partnerAuthCode.create).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  it('autre boutique de la plateforme déjà active pour ce vendeur → vendor_already_linked, transaction annulée', async () => {
    h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))
    // La mise à jour conditionnelle (même boutique, ou lien non actif) ne trouve rien.
    h.tx.partnerLink.updateMany.mockResolvedValue({ count: 0 })
    expect(await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION)).toEqual({ ok: false, code: 'vendor_already_linked' })
    expect(h.tx.partnerLink.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'link1', OR: [{ externalVendorId: 'ext-1' }, { status: { not: 'ACTIVE' } }] },
    }))
    await expect(h.transaction.mock.results[0].value).rejects.toBeDefined()
    expect(h.tx.partnerAuthCode.create).not.toHaveBeenCalled()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })
})

// ── Refus ─────────────────────────────────────────────────────────────────────

describe('denyConnectRequest', () => {
  it('consomme la demande et renvoie error=access_denied + state', async () => {
    const res = await denyConnectRequest(TOKEN, IP, session())
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const url = new URL(res.redirectTo)
    expect(`${url.origin}${url.pathname}`).toBe('https://shop.example/cb')
    expect(url.searchParams.get('lang')).toBe('fr')
    expect(url.searchParams.get('error')).toBe('access_denied')
    expect(url.searchParams.get('state')).toBe(STATE)
    expect(url.searchParams.has('code')).toBe(false)
    expect(h.reqUpdateMany).toHaveBeenCalledWith({
      where: { id: 'req1', usedAt: null, expiresAt: { gt: expect.any(Date) } },
      data:  { usedAt: expect.any(Date) },
    })
    expect(auditOf('DENIED')).toMatchObject({
      actorType: 'VENDOR', actorId: 'u-session', partnerAppId: 'p1', ip: IP, metadata: { requestId: 'req1' },
    })
  })

  it('sans session → audit DENIED sans actorId', async () => {
    const res = await denyConnectRequest(TOKEN, IP)
    expect(res.ok).toBe(true)
    expect(auditOf('DENIED').actorId).toBeUndefined()
  })

  it('demande invalide, déjà consommée ou limite atteinte → invalid_request', async () => {
    h.reqFind.mockResolvedValueOnce(null)
    expect(await denyConnectRequest(TOKEN, IP)).toEqual({ ok: false, code: 'invalid_request' })

    h.reqUpdateMany.mockResolvedValueOnce({ count: 0 })
    expect(await denyConnectRequest(TOKEN, IP)).toEqual({ ok: false, code: 'invalid_request' })

    h.rateLimit.mockResolvedValueOnce(false)
    expect(await denyConnectRequest(TOKEN, IP)).toEqual({ ok: false, code: 'invalid_request' })
    expect(h.reqUpdateMany).toHaveBeenCalledTimes(1)
    expect(h.auditCreate).not.toHaveBeenCalled()
  })
})

// ── Conditions d'utilisation ──────────────────────────────────────────────────

describe('conditions d’utilisation', () => {
  const existing = () => h.userFind.mockResolvedValue(dbUser({ id: 'u-session', vendor: { id: 'v-session' } }))

  it('la vue demande l’accord : toujours à la création, sinon s’il manque', async () => {
    expect(await getAuthorizeView(TOKEN, null)).toMatchObject({ kind: 'create-account', termsRequired: true })
    existing()
    expect(await getAuthorizeView(TOKEN, session())).toMatchObject({ kind: 'link-session', termsRequired: false })
    h.hasAccepted.mockResolvedValue(false)
    expect(await getAuthorizeView(TOKEN, session())).toMatchObject({ kind: 'link-session', termsRequired: true })
    expect(h.hasAccepted).toHaveBeenLastCalledWith('v-session')
  })

  it.each([['case décochée', null], ['autre version', '2026-01-01']])(
    '%s : création et liaison refusées, demande non consommée', async (_label, accepted) => {
      expect(await authorizeConnectRequest(TOKEN, null, IP, accepted)).toEqual({ ok: false, code: 'terms_required' })
      existing()
      h.hasAccepted.mockResolvedValue(false)
      expect(await authorizeConnectRequest(TOKEN, session(), IP, accepted)).toEqual({ ok: false, code: 'terms_required' })
      expect(h.transaction).not.toHaveBeenCalled()
    })

  it('création : accord enregistré dans la transaction du compte', async () => {
    expect((await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).ok).toBe(true)
    expect(h.recordTerms).toHaveBeenCalledExactlyOnceWith('v-new', h.tx)
  })

  it('liaison d’un compte existant : accord enregistré dans la transaction du lien', async () => {
    existing()
    h.hasAccepted.mockResolvedValue(false)
    expect((await authorizeConnectRequest(TOKEN, session(), IP, TERMS_VERSION)).ok).toBe(true)
    expect(h.recordTerms).toHaveBeenCalledExactlyOnceWith('v-session', h.tx)
  })

  it('déjà d’accord : rien à cocher, rien à enregistrer', async () => {
    existing()
    expect((await authorizeConnectRequest(TOKEN, session(), IP)).ok).toBe(true)
    expect(h.recordTerms).not.toHaveBeenCalled()
  })
})
