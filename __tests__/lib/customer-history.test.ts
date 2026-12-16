// Historique des retours côté client final (/mes-retours) : code par e-mail,
// lien WhatsApp, session de 10 minutes, lecture de l'historique.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  codeCreate:      vi.fn(),
  codeUpdateMany:  vi.fn(),
  codeFindFirst:   vi.fn(),
  sessionCreate:   vi.fn(),
  sessionFind:     vi.fn(),
  sessionDelete:   vi.fn(),
  sessionDeleteMany: vi.fn(),
  linkCreate:      vi.fn(),
  linkFind:        vi.fn(),
  linkUpdate:      vi.fn(),
  claimCount:      vi.fn(),
  claimFindMany:   vi.fn(),
  queryRaw:        vi.fn(),
  rateLimit:       vi.fn(),
  sendMail:        vi.fn(),
  logError:        vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    customerAccessCode:  { create: h.codeCreate, updateMany: h.codeUpdateMany, findFirst: h.codeFindFirst },
    customerSession:     { create: h.sessionCreate, findUnique: h.sessionFind, delete: h.sessionDelete, deleteMany: h.sessionDeleteMany },
    customerHistoryLink: { create: h.linkCreate, findUnique: h.linkFind, update: h.linkUpdate },
    claim:               { count: h.claimCount, findMany: h.claimFindMany },
    $queryRaw:           h.queryRaw,
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: {} }))

import { hashApiKey as hashToken } from '@/lib/utils'
import {
  CUSTOMER_CODE_TTL_MS,
  CUSTOMER_SESSION_TTL_MS,
  createHistoryLink,
  endCustomerSession,
  getCustomerHistory,
  normalizeContactEmail,
  openHistoryLink,
  readCustomerSession,
  requestCustomerCode,
  verifyCustomerCode,
} from '@/lib/customer-history'

const EMAIL = 'Karim.B@Exemple.com'
const LINK = `fmh_${'A'.repeat(43)}`
const IP = '198.51.100.7'
const texts = (code: string) => ({ subject: 'Code', text: `Votre code : ${code}`, html: `<b>${code}</b>` })

// `after()` simulé : les tâches attendent que le test les lance, comme en
// production elles attendent la fin de la réponse.
let deferred: (() => Promise<void>)[] = []
const delivery = {
  defer: (task: () => Promise<void>) => { deferred.push(task) },
  send:  (m: { to: string; subject: string; text: string; html: string }) => h.sendMail(m),
  texts,
}
async function afterResponse() {
  const tasks = deferred
  deferred = []
  for (const t of tasks) await t()
}
/** Demande de code, puis tâches d'après-réponse. */
async function request(email = EMAIL) {
  const res = await requestCustomerCode(email, IP, delivery)
  await afterResponse()
  return res
}

type CodeRow = { id: string; contactHash: string; codeHash: string; expiresAt: Date; attempts: number; usedAt: Date | null }
let codes: CodeRow[]
const rl = new Map<string, number>()

beforeEach(() => {
  vi.clearAllMocks()
  codes = []
  deferred = []
  rl.clear()
  h.rateLimit.mockImplementation(async (key: string, max: number) => {
    const n = (rl.get(key) ?? 0) + 1
    if (n > max) return false
    rl.set(key, n)
    return true
  })
  h.claimCount.mockResolvedValue(2)
  h.sendMail.mockResolvedValue(undefined)
  h.codeCreate.mockImplementation(async ({ data }: { data: Omit<CodeRow, 'id' | 'attempts' | 'usedAt'> }) => {
    const row = { id: `c${codes.length + 1}`, attempts: 0, usedAt: null, ...data }
    codes.push(row)
    return row
  })
  h.codeFindFirst.mockImplementation(async () =>
    [...codes].reverse().find((c) => c.usedAt === null && c.expiresAt > new Date()) ?? null)
  h.codeUpdateMany.mockImplementation(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    let count = 0
    for (const c of codes) {
      if (where.id && c.id !== where.id) continue
      if (where.contactHash && c.contactHash !== where.contactHash) continue
      if ('usedAt' in where && where.usedAt === null && c.usedAt !== null) continue
      const att = where.attempts as { lt?: number } | undefined
      if (att?.lt !== undefined && !(c.attempts < att.lt)) continue
      if ((data.attempts as { increment?: number } | undefined)?.increment) c.attempts += 1
      if ('usedAt' in data) c.usedAt = data.usedAt as Date
      count++
    }
    return { count }
  })
  h.sessionCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 's1', ...data }))
})

const sentCode = () => /\b(\d{6})\b/.exec(h.sendMail.mock.calls[0][0].text)![1]

describe('normalizeContactEmail', () => {
  it('minuscules, sans espaces ; adresse invalide → null', () => {
    expect(normalizeContactEmail('  Karim.B@Exemple.COM ')).toBe('karim.b@exemple.com')
    expect(normalizeContactEmail('pas-un-email')).toBeNull()
    expect(normalizeContactEmail('')).toBeNull()
  })
})

describe('requestCustomerCode', () => {
  it('retours existants : code haché envoyé à l’adresse après la réponse, valable 10 minutes, jamais journalisé', async () => {
    expect(await requestCustomerCode(EMAIL, IP, delivery)).toEqual({ ok: true })
    // Rien n'est cherché ni envoyé avant la réponse.
    expect(h.claimCount).not.toHaveBeenCalled()
    expect(h.sendMail).not.toHaveBeenCalled()

    await afterResponse()
    expect(h.sendMail).toHaveBeenCalledTimes(1)
    expect(h.sendMail.mock.calls[0][0].to).toBe('karim.b@exemple.com')
    const code = sentCode()
    const row = codes[0]
    expect(row.contactHash).toBe(hashToken('email:karim.b@exemple.com'))
    expect(row.codeHash).toBe(hashToken(`${row.contactHash}:${code}`))
    const ttl = row.expiresAt.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(CUSTOMER_CODE_TTL_MS - 5_000)
    expect(ttl).toBeLessThanOrEqual(CUSTOMER_CODE_TTL_MS)
    expect(JSON.stringify([h.logError.mock.calls, h.codeCreate.mock.calls])).not.toMatch(new RegExp(`\\b${code}\\b`))
  })

  it('même réponse et même travail avant réponse : adresse connue, inconnue, envoi en échec', async () => {
    const scenarios = [
      { name: 'connue',  setup: () => h.claimCount.mockResolvedValue(2) },
      { name: 'inconnue', setup: () => h.claimCount.mockResolvedValue(0) },
      { name: 'échec',   setup: () => { h.claimCount.mockResolvedValue(2); h.sendMail.mockRejectedValue(new Error('550 <karim.b@exemple.com> refused')) } },
    ]
    const seen: unknown[] = []
    for (const { setup } of scenarios) {
      vi.clearAllMocks()
      rl.clear()
      setup()
      const res = await requestCustomerCode(EMAIL, IP, delivery)
      seen.push({
        res,
        deferred:   deferred.length,
        // Seules les limites d'envoi sont consultées avant la réponse.
        rateLimits: h.rateLimit.mock.calls.length,
        lookups:    h.claimCount.mock.calls.length + h.codeCreate.mock.calls.length + h.sendMail.mock.calls.length,
      })
      await afterResponse()
    }
    expect(seen).toEqual([seen[0], seen[0], seen[0]])
    expect(seen[0]).toEqual({ res: { ok: true }, deferred: 1, rateLimits: 2, lookups: 0 })
  })

  it('aucun retour pour cette adresse : aucun e-mail, aucun code (pas de relais d’envoi)', async () => {
    h.claimCount.mockResolvedValue(0)
    expect(await request()).toEqual({ ok: true })
    expect(h.sendMail).not.toHaveBeenCalled()
    expect(codes).toHaveLength(0)
  })

  it('échec d’envoi : réponse inchangée, journal sans adresse ni code ni message SMTP', async () => {
    h.sendMail.mockRejectedValue(new Error('550 <karim.b@exemple.com> refused'))
    expect(await request()).toEqual({ ok: true })
    const code = sentCode()
    expect(h.logError).toHaveBeenCalledWith('customer_history.code_send_error', { step: 'send', err: 'Error' })
    const logged = JSON.stringify(h.logError.mock.calls)
    expect(logged).not.toMatch(/karim/i)
    expect(logged).not.toContain(code)
    expect(logged).not.toContain('550')
  })

  it('base indisponible après la réponse : journalisé, jamais levé', async () => {
    h.claimCount.mockRejectedValue(new Error('db down'))
    expect(await request()).toEqual({ ok: true })
    expect(h.logError).toHaveBeenCalledWith('customer_history.code_send_error', { step: 'lookup', err: 'Error' })
  })

  it('les retours sont cherchés sans tenir compte de la casse', async () => {
    await request()
    expect(h.claimCount).toHaveBeenCalledWith({
      where: { customerEmail: { equals: 'karim.b@exemple.com', mode: 'insensitive' } },
    })
  })

  it('un nouveau code invalide les précédents', async () => {
    await request()
    await request()
    expect(codes[0].usedAt).not.toBeNull()
    expect(codes[1].usedAt).toBeNull()
  })

  it('adresse invalide → invalid_email ; limites : 3 / 15 min par adresse, 10 / h par IP', async () => {
    expect(await request('nope')).toEqual({ ok: false, code: 'invalid_email' })
    for (let i = 0; i < 3; i++) await request()
    expect(await requestCustomerCode(EMAIL, IP, delivery)).toEqual({ ok: false, code: 'rate_limited' })
    expect(deferred).toHaveLength(0)
    const keys = h.rateLimit.mock.calls.map((c) => c[0] as string)
    expect(keys).toContain(`customer:code-send:${hashToken('email:karim.b@exemple.com')}`)
    expect(keys).toContain(`customer:code-send-ip:${IP}`)
    expect(keys.join(' ')).not.toContain('karim')
  })
})

describe('verifyCustomerCode', () => {
  it('bon code → session de 10 minutes sur l’adresse, code consommé', async () => {
    await request()
    const res = await verifyCustomerCode(EMAIL, sentCode(), IP)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.sessionToken).toMatch(/^fmx_[A-Za-z0-9_-]{43}$/)
    const data = h.sessionCreate.mock.calls[0][0].data
    expect(data).toMatchObject({ tokenHash: hashToken(res.sessionToken), contactType: 'email', contact: 'karim.b@exemple.com' })
    const ttl = data.expiresAt.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(CUSTOMER_SESSION_TTL_MS - 5_000)
    expect(ttl).toBeLessThanOrEqual(CUSTOMER_SESSION_TTL_MS)
    expect(codes[0].usedAt).not.toBeNull()
    // Un code ne sert qu'une fois.
    expect(await verifyCustomerCode(EMAIL, sentCode(), IP)).toEqual({ ok: false, code: 'invalid_code' })
  })

  it('mauvais code → invalid_code ; 6ᵉ essai → too_many_attempts même avec le bon code', async () => {
    await request()
    const code = sentCode()
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
    for (let i = 0; i < 5; i++) {
      expect(await verifyCustomerCode(EMAIL, wrong, IP)).toEqual({ ok: false, code: 'invalid_code' })
    }
    expect(await verifyCustomerCode(EMAIL, code, IP)).toEqual({ ok: false, code: 'too_many_attempts' })
    expect(h.sessionCreate).not.toHaveBeenCalled()
  })

  it('format invalide → invalid_code sans requête ; aucun code en cours → invalid_code', async () => {
    expect(await verifyCustomerCode(EMAIL, '12a456', IP)).toEqual({ ok: false, code: 'invalid_code' })
    expect(await verifyCustomerCode(EMAIL, '123456', IP)).toEqual({ ok: false, code: 'invalid_code' })
    expect(h.sessionCreate).not.toHaveBeenCalled()
  })

  it('limite de vérifications par adresse (10 / h)', async () => {
    for (let i = 0; i < 10; i++) await verifyCustomerCode(EMAIL, '000000', IP)
    expect(await verifyCustomerCode(EMAIL, '000000', IP)).toEqual({ ok: false, code: 'too_many_attempts' })
  })
})

describe('sessions', () => {
  it('session valide → contact ; expirée ou inconnue → null (et supprimée si expirée)', async () => {
    h.sessionFind.mockResolvedValueOnce({ id: 's1', contactType: 'email', contact: 'k@x.dz', expiresAt: new Date(Date.now() + 60_000) })
    expect(await readCustomerSession('fmx_abc')).toMatchObject({ contactType: 'email', contact: 'k@x.dz' })
    expect(h.sessionFind).toHaveBeenCalledWith({ where: { tokenHash: hashToken('fmx_abc') } })

    h.sessionFind.mockResolvedValueOnce({ id: 's2', contactType: 'email', contact: 'k@x.dz', expiresAt: new Date(Date.now() - 1) })
    expect(await readCustomerSession('fmx_old')).toBeNull()
    expect(h.sessionDeleteMany).toHaveBeenCalledWith({ where: { id: 's2' } })

    h.sessionFind.mockResolvedValueOnce(null)
    expect(await readCustomerSession('fmx_none')).toBeNull()
    expect(await readCustomerSession(undefined)).toBeNull()
  })

  it('fin de session : supprimée en base', async () => {
    await endCustomerSession('fmx_abc')
    expect(h.sessionDeleteMany).toHaveBeenCalledWith({ where: { tokenHash: hashToken('fmx_abc') } })
  })
})

describe('liens WhatsApp', () => {
  it('création : jeton fmh_ haché, numéro au format international', async () => {
    h.linkCreate.mockResolvedValue({})
    const token = await createHistoryLink('0555 12 34 56', 'claim-1')
    expect(token).toMatch(/^fmh_[A-Za-z0-9_-]{43}$/)
    expect(h.linkCreate).toHaveBeenCalledWith({
      data: { tokenHash: hashToken(token!), phone: '213555123456', claimId: 'claim-1' },
    })
  })

  it('numéro inutilisable → aucun lien', async () => {
    expect(await createHistoryLink('12', 'claim-1')).toBeNull()
    expect(h.linkCreate).not.toHaveBeenCalled()
  })

  it('ouverture : ne s’use pas, crée une session de 10 minutes sur le numéro', async () => {
    h.linkFind.mockResolvedValue({ id: 'l1', phone: '213555123456', revokedAt: null })
    const first = await openHistoryLink(LINK, IP)
    const second = await openHistoryLink(LINK, IP)
    expect(first.ok && second.ok).toBe(true)
    expect(h.sessionCreate.mock.calls[0][0].data).toMatchObject({ contactType: 'phone', contact: '213555123456' })
    expect(h.linkUpdate).toHaveBeenCalledWith({ where: { id: 'l1' }, data: { lastUsedAt: expect.any(Date) } })
  })

  it('lien révoqué, inconnu ou mal formé → invalid_link sans session', async () => {
    h.linkFind.mockResolvedValueOnce({ id: 'l1', phone: '213555123456', revokedAt: new Date() })
    expect(await openHistoryLink(LINK, IP)).toEqual({ ok: false, code: 'invalid_link' })
    h.linkFind.mockResolvedValueOnce(null)
    expect(await openHistoryLink(LINK, IP)).toEqual({ ok: false, code: 'invalid_link' })
    expect(await openHistoryLink('pas-un-jeton', IP)).toEqual({ ok: false, code: 'invalid_link' })
    expect(h.sessionCreate).not.toHaveBeenCalled()
  })

  it('limite d’ouvertures par IP (30 / h)', async () => {
    h.linkFind.mockResolvedValue({ id: 'l1', phone: '213555123456', revokedAt: null })
    for (let i = 0; i < 30; i++) await openHistoryLink(LINK, IP)
    expect(await openHistoryLink(LINK, IP)).toEqual({ ok: false, code: 'rate_limited' })
  })
})

describe('getCustomerHistory', () => {
  const claim = (over: Record<string, unknown> = {}) => ({
    id: 'cmx0000000000000000000abc1', orderId: 'CMD-1', productName: 'Veste', status: 'APPROVED',
    aiDecision: 'Exchange', type: 'EXCHANGE', createdAt: new Date('2026-11-10T10:00:00Z'),
    processedAt: new Date('2026-11-11T10:00:00Z'), description: 'Motif : Produit défectueux',
    mlInput: { Return_Reason: 'Produit défectueux' }, fraudScore: 82, ipAddress: '1.2.3.4',
    prediction: {
      vendorNote: 'Nous vous envoyons un nouvel article.', vendorNoteAt: '2026-11-11T10:00:00.000Z',
      recommendation: { mlTop: 'Repair' },
    },
    vendor: { companyName: 'Caba Store' },
    decisionEvents: [
      { newStatus: 'APPROVED', newDecision: 'Exchange', createdAt: new Date('2026-11-11T10:00:00Z'), actor: 'vendeur@caba.dz', reason: 'note interne' },
    ],
    ...over,
  })

  it('e-mail : retours de toutes les boutiques, sans score de fraude ni données internes', async () => {
    h.claimFindMany.mockResolvedValue([
      claim(),
      claim({ id: 'cmx0000000000000000000abc2', orderId: 'CMD-2', status: 'PENDING', aiDecision: null, vendor: { companyName: 'Autre Shop' }, decisionEvents: [], prediction: null }),
    ])
    const history = await getCustomerHistory({ contactType: 'email', contact: 'karim.b@exemple.com' })

    expect(h.claimFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { customerEmail: { equals: 'karim.b@exemple.com', mode: 'insensitive' } },
      orderBy: { createdAt: 'desc' },
    }))
    expect(history.summary).toEqual({ total: 2, shops: 2, approved: 1, rejected: 0, open: 1 })
    expect(history.claims[0]).toMatchObject({
      reference: '000abc1'.padStart(10, '0').slice(-10).toUpperCase(),
      shop: 'Caba Store', orderId: 'CMD-1', product: 'Veste', reason: 'Produit défectueux',
      status: 'APPROVED', decision: 'Exchange', shopMessage: 'Nous vous envoyons un nouvel article.',
    })
    expect(history.claims[0].timeline).toEqual([
      { at: '2026-11-10T10:00:00.000Z', kind: 'received' },
      { at: '2026-11-11T10:00:00.000Z', kind: 'status', status: 'APPROVED', decision: 'Exchange' },
    ])

    const json = JSON.stringify(history)
    for (const secret of ['82', 'fraud', '1.2.3.4', 'vendeur@caba.dz', 'note interne', 'mlTop', 'Repair']) {
      expect(json).not.toContain(secret)
    }
  })

  it('note interne d’une correction (override.note) : jamais affichée, ni l’ancien commentaire qu’elle rend caduc', async () => {
    h.claimFindMany.mockResolvedValue([
      // Correction sans commentaire client : seule la note interne existe.
      claim({ prediction: { override: { note: 'Client connu pour abus, ne pas rembourser', at: '2026-11-12T10:00:00.000Z' } } }),
      // Commentaire client antérieur à la correction : caduc, masqué.
      claim({
        id: 'cmx0000000000000000000abc2',
        prediction: {
          vendorNote: 'Échange accordé.', vendorNoteAt: '2026-11-11T10:00:00.000Z',
          override: { note: 'Erreur de saisie, corrigé en réparation', at: '2026-11-12T10:00:00.000Z' },
        },
      }),
    ])
    const history = await getCustomerHistory({ contactType: 'email', contact: 'karim.b@exemple.com' })
    expect(history.claims.map((c) => c.shopMessage)).toEqual([null, null])
    const json = JSON.stringify(history)
    for (const secret of ['abus', 'rembourser', 'Erreur de saisie', 'Échange accordé.']) {
      expect(json).not.toContain(secret)
    }
  })

  it('recommandation du modèle jamais montrée avant la décision, frise comprise', async () => {
    h.claimFindMany.mockResolvedValue([
      claim({
        status: 'IN_PROGRESS', aiDecision: 'Repair',
        decisionEvents: [
          // Passage « en cours » depuis le tableau de bord : newDecision = aiDecision.
          { newStatus: 'IN_PROGRESS', newDecision: 'Repair', createdAt: new Date('2026-11-11T10:00:00Z') },
        ],
      }),
    ])
    const [c] = (await getCustomerHistory({ contactType: 'email', contact: 'karim.b@exemple.com' })).claims
    expect(c.decision).toBeNull()
    expect(c.timeline[1]).toEqual({ at: '2026-11-11T10:00:00.000Z', kind: 'status', status: 'IN_PROGRESS', decision: null })
    expect(JSON.stringify(c)).not.toContain('Repair')
  })

  it('téléphone : retours dont le numéro correspond, quel que soit le format saisi', async () => {
    h.queryRaw.mockResolvedValue([{ id: 'c1' }])
    h.claimFindMany.mockResolvedValue([claim()])
    await getCustomerHistory({ contactType: 'phone', contact: '213555123456' })
    expect(h.queryRaw).toHaveBeenCalledTimes(1)
    expect(h.claimFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['c1'] } } }))
  })
})
