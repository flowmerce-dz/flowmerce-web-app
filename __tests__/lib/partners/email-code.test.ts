import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => {
  const tx = {
    partnerConnectRequest: { updateMany: vi.fn() },
    user:                  { create: vi.fn(), findFirst: vi.fn() },
    partnerLink:           { findUnique: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    partnerAuthCode:       { create: vi.fn(), deleteMany: vi.fn() },
  }
  return {
    tx,
    reqFind:       vi.fn(),
    reqUpdateMany: vi.fn(),
    reqUpdate:     vi.fn(),
    userFindMany:  vi.fn(),
    linkFindFirst: vi.fn(),
    auditCreate:   vi.fn(),
    transaction:   vi.fn(),
    rateLimit:     vi.fn(),
    sendMail:      vi.fn(),
    hasAccepted:   vi.fn(async () => true),
    recordTerms:   vi.fn(),
    logError:      vi.fn(),
    logInfo:       vi.fn(),
    logWarn:       vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerConnectRequest: { findUnique: h.reqFind, updateMany: h.reqUpdateMany, update: h.reqUpdate },
    user:                  { findMany: h.userFindMany },
    partnerLink:           { findFirst: h.linkFindFirst },
    partnerAuditEvent:     { create: h.auditCreate },
    $transaction:          h.transaction,
  },
}))
vi.mock('@/lib/services/vendor-terms', () => ({
  hasAcceptedTerms:      (...a: unknown[]) => h.hasAccepted(...(a as [])),
  recordTermsAcceptance: (...a: unknown[]) => h.recordTerms(...a),
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/partners/mail', () => ({ sendPartnerEmail: (...a: unknown[]) => h.sendMail(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: h.logWarn, info: h.logInfo } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import { sendEmailCode, verifyEmailCode } from '@/lib/partners/email-code'
import { authorizeConnectRequest } from '@/lib/partners/authorization'
import { hashToken } from '@/lib/partners/crypto'
import { TERMS_VERSION } from '@/lib/terms'

const TOKEN = 'fmr_request-token'
const IP = '198.51.100.4'

type Row = Record<string, unknown> & {
  id: string; emailCodeHash: string | null; emailCodeExpiresAt: Date | null
  emailCodeAttempts: number; emailVerifiedUserId: string | null; emailVerifiedAt: Date | null
  usedAt: Date | null; expiresAt: Date
}

let row: Row
const rlCounts = new Map<string, number>()

function freshRow(): Row {
  return {
    id: 'req1', partnerAppId: 'p1', tokenHash: hashToken(TOKEN),
    email: 'ahmed@exemple.com', name: 'Ahmed Benali', phone: '0555', shopName: 'Caba Store',
    externalVendorId: 'ext-1', redirectUri: 'https://shop.example/cb', state: 'state-123456',
    codeChallenge: 'A'.repeat(43), expiresAt: new Date(Date.now() + 300_000), usedAt: null,
    emailCodeHash: null, emailCodeExpiresAt: null, emailCodeAttempts: 0, emailVerifiedUserId: null,
    emailVerifiedAt: null, createdAt: new Date(),
    partnerApp: { id: 'p1', name: 'Boutique <Partenaire>', status: 'APPROVED', logoUrl: null, website: null },
  }
}

const passwordless = { id: 'u1', email: 'ahmed@exemple.com', password: null, role: 'VENDOR', vendor: { id: 'v1' } }

/** Applique un updateMany Prisma minimal sur la ligne simulée. */
function applyUpdateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }) {
  const w = args.where
  if (w.id !== row.id) return { count: 0 }
  if ('usedAt' in w && w.usedAt === null && row.usedAt !== null) return { count: 0 }
  const attempts = w.emailCodeAttempts as { lt?: number } | undefined
  if (attempts?.lt !== undefined && !(row.emailCodeAttempts < attempts.lt)) return { count: 0 }
  const exp = w.expiresAt as { gt?: Date } | undefined
  if (exp?.gt && !(row.expiresAt > exp.gt)) return { count: 0 }
  for (const [k, v] of Object.entries(args.data)) {
    if (v && typeof v === 'object' && 'increment' in v) {
      (row as Record<string, unknown>)[k] = (row[k] as number) + (v as { increment: number }).increment
    } else {
      (row as Record<string, unknown>)[k] = v
    }
  }
  return { count: 1 }
}

const sentCode = (call = 0): string => {
  const text: string = h.sendMail.mock.calls[call][2]
  return /\b(\d{6})\b/.exec(text)![1]
}

const otherCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
const auditActions = () => h.auditCreate.mock.calls.map((c) => c[0].data.action)

beforeEach(() => {
  vi.clearAllMocks()
  row = freshRow()
  h.reqFind.mockImplementation(async () => ({ ...row }))
  h.reqUpdateMany.mockImplementation(async (args) => applyUpdateMany(args))
  h.reqUpdate.mockImplementation(async (args: { data: Record<string, unknown> }) => {
    Object.assign(row, args.data)
    return { ...row }
  })
  h.userFindMany.mockResolvedValue([passwordless])
  h.linkFindFirst.mockResolvedValue(null)
  h.auditCreate.mockResolvedValue({})
  rlCounts.clear()
  // Limiteur simulé : compte par clé, refuse au-delà de max (comme checkRateLimit).
  h.rateLimit.mockImplementation(async (key: string, max: number) => {
    const n = (rlCounts.get(key) ?? 0) + 1
    if (n > max) return false
    rlCounts.set(key, n)
    return true
  })
  h.sendMail.mockResolvedValue(undefined)

  h.transaction.mockImplementation(async (fn: (tx: typeof h.tx) => unknown) => fn(h.tx))
  h.tx.partnerConnectRequest.updateMany.mockImplementation(async (args) => applyUpdateMany(args))
  h.tx.partnerLink.findUnique.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
    where.partnerAppId_vendorId ? { id: 'link1' } : null)
  h.tx.partnerLink.createMany.mockResolvedValue({ count: 1 })
  h.tx.partnerLink.updateMany.mockResolvedValue({ count: 1 })
  h.tx.partnerAuthCode.create.mockResolvedValue({ id: 'ac1' })
})

describe('sendEmailCode', () => {
  it('stocke le condensat lié à la demande, envoie le code brut, ne le journalise jamais', async () => {
    row.emailCodeAttempts = 3
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: true })

    expect(h.rateLimit).toHaveBeenCalledWith('partners:email-code:req1', 3, 900_000)
    expect(h.sendMail).toHaveBeenCalledTimes(1)
    const [to, subject, text, html] = h.sendMail.mock.calls[0]
    expect(to).toBe('ahmed@exemple.com')
    expect(subject).toBe('Votre code de confirmation Flowmerce')
    const code = sentCode()
    expect(code).toMatch(/^\d{6}$/)
    expect(text).toContain('Boutique <Partenaire>')
    expect(text).toContain('10 minutes')
    expect(text).toContain("si vous n'êtes pas à l'origine de cette demande, ignorez ce message")
    expect(html).toContain(code)
    expect(html).toContain('Boutique &lt;Partenaire&gt;')
    expect(html).not.toContain('<Partenaire>')

    expect(row.emailCodeHash).toBe(hashToken(`req1:${code}`))
    expect(row.emailCodeAttempts).toBe(0)
    const ttl = row.emailCodeExpiresAt!.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(595_000)
    expect(ttl).toBeLessThanOrEqual(600_000)

    expect(auditActions()).toEqual(['EMAIL_CODE_SENT'])
    expect(h.auditCreate.mock.calls[0][0].data).toMatchObject({ ip: IP, partnerAppId: 'p1', metadata: { requestId: 'req1' } })

    const everythingLogged = JSON.stringify([
      h.auditCreate.mock.calls, h.logError.mock.calls, h.logInfo.mock.calls, h.logWarn.mock.calls,
      h.reqUpdateMany.mock.calls, h.reqUpdate.mock.calls,
    ])
    expect(everythingLogged).not.toMatch(new RegExp(`\\b${code}\\b`))
  })

  it('compte avec mot de passe ou ADMIN → not_applicable, rien envoyé', async () => {
    h.userFindMany.mockResolvedValueOnce([{ ...passwordless, password: 'bcrypt-hash' }])
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'not_applicable' })
    h.userFindMany.mockResolvedValueOnce([{ ...passwordless, role: 'ADMIN' }])
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'not_applicable' })
    expect(h.sendMail).not.toHaveBeenCalled()
    expect(row.emailCodeHash).toBeNull()
  })

  it('demande invalide → invalid_request', async () => {
    h.reqFind.mockResolvedValueOnce(null)
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'invalid_request' })
    expect(h.sendMail).not.toHaveBeenCalled()
  })

  it('compte recherché sans tenir compte de la casse ; plusieurs variantes → not_applicable', async () => {
    h.userFindMany.mockResolvedValueOnce([{ ...passwordless, email: 'Ahmed@Exemple.COM' }])
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: true })
    expect(h.userFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: { equals: 'ahmed@exemple.com', mode: 'insensitive' } }, take: 2,
    }))

    h.userFindMany.mockResolvedValueOnce([passwordless, { ...passwordless, id: 'u2', email: 'AHMED@exemple.com' }])
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'not_applicable' })
    expect(h.sendMail).toHaveBeenCalledTimes(1)
  })

  it('6ᵉ envoi pour le même compte sur des demandes différentes → rate_limited', async () => {
    for (let i = 1; i <= 5; i++) {
      row = { ...freshRow(), id: `req${i}` }
      expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: true })
    }
    row = { ...freshRow(), id: 'req6' }
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'rate_limited' })
    expect(h.rateLimit).toHaveBeenCalledWith('partners:email-code-send-user:u1', 5, 3_600_000)
    expect(h.sendMail).toHaveBeenCalledTimes(5)
    expect(row.emailCodeHash).toBeNull()
  })

  it('limite de 3 envois / 15 min → rate_limited', async () => {
    h.rateLimit.mockResolvedValue(false)
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'rate_limited' })
    expect(h.sendMail).not.toHaveBeenCalled()
    expect(row.emailCodeHash).toBeNull()
  })

  it("échec d'envoi → send_failed, journal avec l'identifiant de demande uniquement", async () => {
    h.sendMail.mockRejectedValue(new Error('smtp down'))
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'send_failed' })
    expect(h.logError).toHaveBeenCalledWith('partners.email_code_send_error', { requestId: 'req1' })
    expect(auditActions()).toEqual([])
  })
})

describe('sendEmailCode — plafonds contre l’envoi en masse', () => {
  beforeEach(() => {
    h.userFindMany.mockResolvedValue([])
  })

  it('une plateforme : au plus 100 codes par heure, toutes adresses et demandes confondues', async () => {
    for (let i = 1; i <= 100; i++) {
      row = { ...freshRow(), id: `req${i}`, email: `client${i}@exemple.com` }
      expect(await sendEmailCode(TOKEN, `198.51.100.${i % 200}`)).toEqual({ ok: true })
    }
    row = { ...freshRow(), id: 'req101', email: 'client101@exemple.com' }
    expect(await sendEmailCode(TOKEN, '203.0.113.9')).toEqual({ ok: false, code: 'rate_limited' })
    expect(h.rateLimit).toHaveBeenCalledWith('partners:email-code-send-partner:p1', 100, 3_600_000)
    expect(h.sendMail).toHaveBeenCalledTimes(100)
  })

  it('une adresse IP : au plus 20 codes par heure', async () => {
    for (let i = 1; i <= 20; i++) {
      row = { ...freshRow(), id: `req${i}`, email: `client${i}@exemple.com` }
      expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: true })
    }
    row = { ...freshRow(), id: 'req21', email: 'client21@exemple.com' }
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'rate_limited' })
    expect(h.rateLimit).toHaveBeenCalledWith(`partners:email-code-send-ip:${IP}`, 20, 3_600_000)
    expect(h.sendMail).toHaveBeenCalledTimes(20)
  })

  it('une adresse IP au-delà de sa limite ne bloque pas toute la plateforme', async () => {
    for (let i = 1; i <= 150; i++) {
      row = { ...freshRow(), id: `req${i}`, email: `client${i}@exemple.com` }
      await sendEmailCode(TOKEN, IP)
    }
    row = { ...freshRow(), id: 'req151', email: 'client151@exemple.com' }
    expect(await sendEmailCode(TOKEN, '198.51.100.7')).toEqual({ ok: true })
    expect(h.sendMail).toHaveBeenCalledTimes(21)
  })

  it('sans adresse IP connue : le plafond par plateforme s’applique seul', async () => {
    expect(await sendEmailCode(TOKEN, null)).toEqual({ ok: true })
    const keys = h.rateLimit.mock.calls.map((c) => c[0] as string)
    expect(keys.some((k) => k.startsWith('partners:email-code-send-ip:'))).toBe(false)
    expect(keys).toContain('partners:email-code-send-partner:p1')
  })
})

describe('création de compte : preuve de possession de l’adresse', () => {
  beforeEach(() => {
    h.userFindMany.mockResolvedValue([])
  })

  it('aucun compte : code envoyé à l’adresse déclarée, texte de création de compte', async () => {
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: true })
    const [to, , text, html] = h.sendMail.mock.calls[0]
    expect(to).toBe('ahmed@exemple.com')
    expect(text).toContain('créer votre compte Flowmerce')
    expect(html).toContain(sentCode())
    expect(auditActions()).toEqual(['EMAIL_CODE_SENT'])
    expect(h.auditCreate.mock.calls[0][0].data.vendorId).toBeUndefined()
  })

  it('limite par adresse (toutes demandes, 5 / h), clé sans l’adresse en clair', async () => {
    for (let i = 1; i <= 5; i++) {
      row = { ...freshRow(), id: `req${i}` }
      expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: true })
    }
    row = { ...freshRow(), id: 'req6' }
    expect(await sendEmailCode(TOKEN, IP)).toEqual({ ok: false, code: 'rate_limited' })
    const keys = h.rateLimit.mock.calls.map((c) => c[0] as string)
    expect(keys).toContain(`partners:email-code-send-email:${hashToken('ahmed@exemple.com')}`)
    expect(keys.join(' ')).not.toContain('ahmed@exemple.com')
  })

  it('code correct → emailVerifiedAt posé, aucun compte rattaché ; mauvais code → rien', async () => {
    await sendEmailCode(TOKEN, IP)
    const code = sentCode()
    expect(await verifyEmailCode(TOKEN, otherCode(code), IP)).toEqual({ ok: false, code: 'invalid_code' })
    expect(row.emailVerifiedAt).toBeNull()

    expect(await verifyEmailCode(TOKEN, code, IP)).toEqual({ ok: true })
    expect(row.emailVerifiedAt).toBeInstanceOf(Date)
    expect(row.emailVerifiedUserId).toBeNull()
    expect(auditActions()).toEqual(['EMAIL_CODE_SENT', 'EMAIL_CODE_FAILED', 'EMAIL_CODE_VERIFIED'])
  })

  it('sans code vérifié, l’autorisation ne crée pas de compte ; après vérification, elle le crée', async () => {
    h.tx.user.findFirst.mockResolvedValue(null)
    h.tx.user.create.mockResolvedValue({ id: 'u-new', vendor: { id: 'v-new' } })
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(h.tx.user.create).not.toHaveBeenCalled()

    await sendEmailCode(TOKEN, IP)
    expect(await verifyEmailCode(TOKEN, sentCode(), IP)).toEqual({ ok: true })
    const res = await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    expect(h.tx.user.create).toHaveBeenCalledTimes(1)
  })
})

describe('verifyEmailCode', () => {
  it('mauvais code → invalid_code et essais +1 ; code correct → emailVerifiedUserId posé', async () => {
    await sendEmailCode(TOKEN, IP)
    const code = sentCode()

    expect(await verifyEmailCode(TOKEN, otherCode(code), IP)).toEqual({ ok: false, code: 'invalid_code' })
    expect(row.emailCodeAttempts).toBe(1)
    expect(row.emailVerifiedUserId).toBeNull()
    const failed = h.auditCreate.mock.calls.find((c) => c[0].data.action === 'EMAIL_CODE_FAILED')![0].data
    expect(failed).toMatchObject({ ip: IP, metadata: { requestId: 'req1', reason: 'wrong' } })

    expect(await verifyEmailCode(TOKEN, code, IP)).toEqual({ ok: true })
    expect(row.emailCodeAttempts).toBe(2)
    expect(row.emailVerifiedUserId).toBe('u1')
    expect(auditActions()).toEqual(['EMAIL_CODE_SENT', 'EMAIL_CODE_FAILED', 'EMAIL_CODE_VERIFIED'])
    expect(JSON.stringify(h.auditCreate.mock.calls)).not.toMatch(new RegExp(`\\b${code}\\b`))
  })

  it("l'incrément des essais est atomique (updateMany conditionnel sur emailCodeAttempts < 5)", async () => {
    await sendEmailCode(TOKEN, IP)
    h.reqUpdateMany.mockClear()
    await verifyEmailCode(TOKEN, '000000', IP)
    expect(h.reqUpdateMany).toHaveBeenCalledWith({
      where: { id: 'req1', emailCodeAttempts: { lt: 5 } },
      data:  { emailCodeAttempts: { increment: 1 } },
    })
  })

  it('format non numérique → invalid_code, compte un essai', async () => {
    await sendEmailCode(TOKEN, IP)
    expect(await verifyEmailCode(TOKEN, '12a456', IP)).toEqual({ ok: false, code: 'invalid_code' })
    expect(await verifyEmailCode(TOKEN, ` ${sentCode()}`, IP)).toEqual({ ok: false, code: 'invalid_code' })
    expect(row.emailCodeAttempts).toBe(2)
  })

  it('6ᵉ essai → too_many_attempts même avec le bon code', async () => {
    await sendEmailCode(TOKEN, IP)
    const code = sentCode()
    for (let i = 0; i < 5; i++) {
      expect(await verifyEmailCode(TOKEN, otherCode(code), IP)).toEqual({ ok: false, code: 'invalid_code' })
    }
    expect(await verifyEmailCode(TOKEN, code, IP)).toEqual({ ok: false, code: 'too_many_attempts' })
    expect(row.emailCodeAttempts).toBe(5)
    expect(row.emailVerifiedUserId).toBeNull()
    const last = h.auditCreate.mock.calls.at(-1)![0].data
    expect(last).toMatchObject({ action: 'EMAIL_CODE_FAILED', metadata: { reason: 'too_many_attempts' } })
  })

  it('un nouvel envoi remet les essais à zéro', async () => {
    await sendEmailCode(TOKEN, IP)
    for (let i = 0; i < 5; i++) await verifyEmailCode(TOKEN, otherCode(sentCode()), IP)
    await sendEmailCode(TOKEN, IP)
    expect(row.emailCodeAttempts).toBe(0)
    expect(await verifyEmailCode(TOKEN, sentCode(1), IP)).toEqual({ ok: true })
  })

  it('code expiré → expired_code', async () => {
    await sendEmailCode(TOKEN, IP)
    const code = sentCode()
    row.emailCodeExpiresAt = new Date(Date.now() - 1)
    expect(await verifyEmailCode(TOKEN, code, IP)).toEqual({ ok: false, code: 'expired_code' })
    expect(row.emailVerifiedUserId).toBeNull()
    const last = h.auditCreate.mock.calls.at(-1)![0].data
    expect(last).toMatchObject({ action: 'EMAIL_CODE_FAILED', metadata: { reason: 'expired' } })
  })

  it('aucun code envoyé → expired_code', async () => {
    expect(await verifyEmailCode(TOKEN, '123456', IP)).toEqual({ ok: false, code: 'expired_code' })
  })

  it("un code d'une autre demande ne vaut pas pour celle-ci", async () => {
    await sendEmailCode(TOKEN, IP)
    const code = sentCode()
    row.emailCodeHash = hashToken(`req-other:${code}`)
    expect(await verifyEmailCode(TOKEN, code, IP)).toEqual({ ok: false, code: 'invalid_code' })
  })

  it('demande invalide ou compte non éligible → invalid_request, aucun essai compté', async () => {
    h.reqFind.mockResolvedValueOnce(null)
    expect(await verifyEmailCode(TOKEN, '123456', IP)).toEqual({ ok: false, code: 'invalid_request' })
    h.userFindMany.mockResolvedValueOnce([{ ...passwordless, password: 'bcrypt-hash' }])
    expect(await verifyEmailCode(TOKEN, '123456', IP)).toEqual({ ok: false, code: 'invalid_request' })
    expect(row.emailCodeAttempts).toBe(0)
  })

  it('plusieurs comptes en variantes de casse → invalid_request, aucun essai compté', async () => {
    await sendEmailCode(TOKEN, IP)
    h.userFindMany.mockResolvedValueOnce([passwordless, { ...passwordless, id: 'u2', email: 'AHMED@exemple.com' }])
    expect(await verifyEmailCode(TOKEN, sentCode(), IP)).toEqual({ ok: false, code: 'invalid_request' })
    expect(row.emailCodeAttempts).toBe(0)
    expect(row.emailVerifiedUserId).toBeNull()
  })

  it('limite par compte (10 / h, toutes demandes) → too_many_attempts sans essai consommé ni audit', async () => {
    // 10 vérifications réparties sur deux demandes (5 essais chacune).
    for (const id of ['reqA', 'reqB']) {
      row = { ...freshRow(), id }
      await sendEmailCode(TOKEN, IP)
      for (let i = 0; i < 5; i++) await verifyEmailCode(TOKEN, otherCode(sentCode(h.sendMail.mock.calls.length - 1)), IP)
    }
    row = { ...freshRow(), id: 'reqC' }
    await sendEmailCode(TOKEN, IP)
    const code = sentCode(h.sendMail.mock.calls.length - 1)
    h.auditCreate.mockClear()

    expect(await verifyEmailCode(TOKEN, code, IP)).toEqual({ ok: false, code: 'too_many_attempts' })
    expect(h.rateLimit).toHaveBeenCalledWith('partners:email-code-verify-user:u1', 10, 3_600_000)
    expect(row.emailCodeAttempts).toBe(0)
    expect(row.emailVerifiedUserId).toBeNull()
    expect(h.auditCreate).not.toHaveBeenCalled()
  })

  it('code correct → autorisation possible sans session', async () => {
    expect(await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })

    await sendEmailCode(TOKEN, IP)
    expect(await verifyEmailCode(TOKEN, sentCode(), IP)).toEqual({ ok: true })

    const res = await authorizeConnectRequest(TOKEN, null, IP, TERMS_VERSION)
    expect(res.ok).toBe(true)
    expect(h.tx.partnerLink.createMany.mock.calls[0][0].data).toMatchObject([{ partnerAppId: 'p1', vendorId: 'v1' }])
    expect(row.usedAt).toBeInstanceOf(Date)
  })
})
