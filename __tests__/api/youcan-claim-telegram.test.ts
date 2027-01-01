// Suivi Telegram d'une réclamation YouCan, de bout en bout, sans réseau ni
// base : la session de retour a été créée par la clé de partenaire YouCan
// (order_id YC-001-1), le client soumet le formulaire hébergé
// (POST /api/v1/returns + X-Return-Token, source HOSTED_PAGE).
//
// Le vrai code est exécuté d'un bout à l'autre : résolution de la session,
// soumission, ingestion, notifications Telegram, jetons et liaisons, webhook
// du bot client, décision du vendeur (PATCH /api/claims/[claimId]). Seuls
// sont simulés : la base (petite base en mémoire ci-dessous), l'API Bot de
// Telegram (`fetch`), l'e-mail, WhatsApp, le score de fraude et le limiteur.
//
// Placé dans __tests__/api et non dans __tests__/integration : ce dernier
// dossier est réservé aux tests sur base réelle (vitest.integration.config.ts)
// et exclu de `vitest run`.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

// ── Base en mémoire ─────────────────────────────────────────────────────────
// Juste ce que le parcours lit et écrit, avec les filtres Prisma qu'il
// utilise : égalité (null compris), { in }, { gte }, { lte }, OR.

const h = vi.hoisted(() => {
  type Row = Record<string, unknown>

  const env: Record<string, string | undefined> = {}
  const pending: Promise<unknown>[] = []

  const db = {
    partnerApps: new Map<string, Row>(),
    vendors:     [] as Row[],
    apiKeys:     [] as Row[],
    sessions:    [] as Row[],
    policies:    new Map<string, Row>(),
    claims:      [] as Row[],
    events:      [] as Row[],
    links:       [] as Row[],
    tokens:      [] as Row[],
    seq:         0,
  }

  function matches(row: Row, where: Row | undefined): boolean {
    for (const [k, cond] of Object.entries(where ?? {})) {
      if (k === 'OR') {
        if (!(cond as Row[]).some((c) => matches(row, c))) return false
        continue
      }
      const v = row[k] ?? null
      if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
        const c = cond as { in?: unknown[]; gte?: Date; lte?: Date }
        if (c.in && !c.in.includes(v)) return false
        if (c.gte && !(v instanceof Date && v >= c.gte)) return false
        if (c.lte && !(v instanceof Date && v <= c.lte)) return false
        continue
      }
      if (v !== cond) return false
    }
    return true
  }

  function vendorOf(id: unknown): Row | undefined {
    return db.vendors.find((v) => v.id === id)
  }

  function pick(row: Row | undefined, select: Row | undefined): Row | null {
    if (!row) return null
    if (!select) return { ...row }
    const out: Row = {}
    for (const [k, v] of Object.entries(select)) {
      if (!v) continue
      if (k === 'vendor' && typeof v === 'object') {
        out.vendor = pick(vendorOf(row.vendorId), (v as { select?: Row }).select)
        continue
      }
      out[k] = row[k] ?? null
    }
    return out
  }

  function apply(row: Row, data: Row): void {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in (v as Row)) {
        row[k] = Number(row[k] ?? 0) + Number((v as { increment: number }).increment)
      } else {
        row[k] = v
      }
    }
  }

  const nextId = (prefix: string) => `${prefix}_${++db.seq}`

  const prisma: Row = {
    $transaction: (cb: (tx: unknown) => unknown) => cb(prisma),
    returnSession: {
      findUnique: async ({ where }: { where: { token: string } }) => {
        const s = db.sessions.find((x) => x.token === where.token)
        if (!s) return null
        const key = db.apiKeys.find((k) => k.id === s.vendorId)!
        const vendor = vendorOf(key.vendorId)!
        return {
          ...s,
          vendor: {
            ...key,
            vendor:     { ...vendor, returnPolicy: db.policies.get(vendor.id as string) ?? null },
            partnerApp: key.partnerAppId ? { status: db.partnerApps.get(key.partnerAppId as string)?.status } : null,
          },
        }
      },
      update: async ({ where, data }: { where: { token: string }; data: Row }) => {
        const s = db.sessions.find((x) => x.token === where.token)!
        apply(s, data)
        return s
      },
    },
    returnPolicy: {
      findUnique: async ({ where }: { where: { vendorId: string } }) => db.policies.get(where.vendorId) ?? null,
    },
    apiKey: {
      update:   async () => ({}),
      findMany: async ({ where }: { where: Row }) =>
        db.apiKeys.filter((k) => matches(k, where)).map((k) => ({
          id:           k.id,
          partnerAppId: k.partnerAppId,
          partnerApp:   k.partnerAppId ? { name: db.partnerApps.get(k.partnerAppId as string)!.name } : null,
        })),
    },
    vendor: {
      findUnique: async ({ where, select }: { where: Row; select?: Row }) =>
        pick(db.vendors.find((v) => matches(v, where)), select),
    },
    claim: {
      findFirst: async ({ where, select }: { where: Row; select?: Row }) =>
        pick(db.claims.find((c) => matches(c, where)), select),
      findUnique: async ({ where, select }: { where: Row; select?: Row }) =>
        pick(db.claims.find((c) => matches(c, where)), select),
      create: async ({ data }: { data: Row }) => {
        // Historique imbriqué (refus d'office) : conservé à part.
        const { decisionEvents, ...fields } = data
        if (decisionEvents) db.events.push(decisionEvents as Row)
        const row: Row = {
          id: nextId('claim'), createdAt: new Date(), aiScore: null, mlFailed: false, mlAttempts: 0, ...fields,
        }
        db.claims.push(row)
        return { ...row }
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = db.claims.find((c) => matches(c, where))!
        apply(row, data)
        return { ...row }
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const rows = db.claims.filter((c) => matches(c, where))
        rows.forEach((r) => apply(r, data))
        return { count: rows.length }
      },
    },
    claimDecisionEvent: {
      create: async ({ data }: { data: Row }) => {
        db.events.push(data)
        return data
      },
    },
    // Boutique YouCan sans société de livraison reliée.
    deliveryIntegration: { findMany: async () => [], findUnique: async () => null },
    claimNotificationLog: { findFirst: async () => null },
    telegramLinkToken: {
      create: async ({ data }: { data: Row }) => {
        const row = { id: nextId('tok'), usedAt: null, ...data }
        db.tokens.push(row)
        return row
      },
      findUnique: async ({ where }: { where: Row }) => db.tokens.find((t) => matches(t, where)) ?? null,
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const rows = db.tokens.filter((t) => matches(t, where))
        rows.forEach((r) => apply(r, data))
        return { count: rows.length }
      },
    },
    telegramLink: {
      findMany: async ({ where, select }: { where: Row; select?: Row }) =>
        db.links
          .filter((l) => matches(l, where))
          .sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime())
          .map((l) => pick(l, select)),
      findFirst: async ({ where }: { where: Row }) => db.links.find((l) => matches(l, where)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row: Row = {
          id: nextId('link'), createdAt: new Date(), lastActiveAt: new Date(),
          revokedAt: null, pausedUntil: null, dailySummary: true, ...data,
        }
        db.links.push(row)
        return { ...row }
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = db.links.find((l) => matches(l, where))!
        apply(row, data)
        return { ...row }
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const rows = db.links.filter((l) => matches(l, where))
        rows.forEach((r) => apply(r, data))
        return { count: rows.length }
      },
    },
  }

  return {
    env, pending, db, prisma,
    fetch:           vi.fn(),
    log:             { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    logNotification: vi.fn(),
    sendEmail:       vi.fn(),
    session:         vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
// Conditions d'utilisation acceptées (le blocage a ses tests : terms-gate.test.ts).
vi.mock('@/lib/terms-guard', () => ({ termsRequiredResponse: async () => null, requireTermsAccepted: async () => {} }))
vi.mock('@/lib/env', () => ({ env: h.env }))
vi.mock('@/lib/logger', () => ({ log: h.log }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => true) }))
vi.mock('@/lib/fraud-score', () => ({
  readCustomerActivity:    vi.fn(async () => ({ totalClaims: 0, refusalPoints: 0, totalRefusals: 0, distinctVendors: 0 })),
  isKnownCustomer:         vi.fn(() => false),
  computeAdjustedFraudScore: vi.fn(() => ({ rawScore: 0, adjustedScore: 0, pastReturns: 0, adjustedPastReturns: 0 })),
  recordClaim:             vi.fn(async () => undefined),
}))
vi.mock('@/lib/services/notification-log', () => ({ logNotification: h.logNotification }))
vi.mock('@/lib/email', () => ({
  sendEmail:  h.sendEmail,
  escapeHtml: (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
}))
vi.mock('@/lib/whatsapp/client', () => ({ isWhatsAppConfigured: () => false, sendWhatsAppTemplate: vi.fn() }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: h.session }))
// after() exige un contexte de requête Next : la tâche est lancée tout de
// suite et attendue par flush(), comme elle le serait après la réponse.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { h.pending.push(Promise.resolve().then(task)) },
}))
// Vraie fonction, enveloppée pour compter ses appels.
vi.mock('@/lib/telegram/notify', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/telegram/notify')>()
  return { ...real, telegramNotifyVendorNewClaim: vi.fn(real.telegramNotifyVendorNewClaim) }
})

import { POST as submitReturnRoute } from '@/app/api/v1/returns/route'
import { PATCH as decideClaimRoute } from '@/app/api/claims/[claimId]/route'
import { handleTelegramUpdate } from '@/lib/telegram/webhook'
import { telegramNotifyVendorNewClaim } from '@/lib/telegram/notify'
import { loadClaimChannels } from '@/lib/services/claim-channel'

// ── Données ─────────────────────────────────────────────────────────────────

const VENDOR_TOKEN   = '111111:VENDOR-BOT-TOKEN'
const CUSTOMER_TOKEN = '222222:CUSTOMER-BOT-TOKEN'
const BASE_URL       = 'https://app.flowmerce.dz'

const DAY = 86_400_000
const isoDay = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().slice(0, 10)

// Valeurs que la création de session accepte (HTML_RE de
// /api/return-sessions refuse « <…> » mais pas un « < », « > » ou « & »
// isolé) et qui doivent rester lisibles dans le HTML de Telegram.
const SAFE_NAME    = 'Sara Benali'
const SAFE_PRODUCT = 'Robe en lin'
const TRICKY_NAME    = 'Amine<3 & Co'
const TRICKY_PRODUCT = 'Robe 2>1 & <promo'

const ANSWERS = {
  reason:             'Produit défectueux',
  desired_resolution: 'REFUND',
  description:        'Couture décousue à la réception.',
}

function configureTelegram({ vendor = true, customer = true } = {}) {
  Object.assign(h.env, {
    TELEGRAM_VENDOR_BOT_TOKEN:        vendor ? VENDOR_TOKEN : undefined,
    TELEGRAM_VENDOR_BOT_USERNAME:     vendor ? 'FlowmerceMerchantBot' : undefined,
    TELEGRAM_VENDOR_WEBHOOK_SECRET:   vendor ? 'v'.repeat(43) : undefined,
    TELEGRAM_CUSTOMER_BOT_TOKEN:      customer ? CUSTOMER_TOKEN : undefined,
    TELEGRAM_CUSTOMER_BOT_USERNAME:   customer ? 'FlowmerceRetoursBot' : undefined,
    TELEGRAM_CUSTOMER_WEBHOOK_SECRET: customer ? 'c'.repeat(43) : undefined,
  })
}

function addSession(over: Record<string, unknown> = {}) {
  h.db.sessions.push({
    id:              `s_${h.db.sessions.length + 1}`,
    token:           'ret_youcan_1',
    vendorId:        'k_youcan',          // clé API de la session : clé du partenaire YouCan
    orderId:         'YC-001-1',
    customerId:      'yc-customer-42',
    customerName:    SAFE_NAME,
    customerEmail:   'sara@exemple.dz',
    customerPhone:   null,
    customerWilaya:  null,
    customerAge:     null,
    customerGender:  null,
    paymentMethod:   null,
    shippingMethod:  null,
    shippingCost:    null,
    productName:     SAFE_PRODUCT,
    productPrice:    4500,
    productQuantity: 1,
    orderTotal:      4500,
    orderDate:       isoDay(3 * DAY),
    shopName:        'Boutique Atlas',
    expiresAt:       new Date(Date.now() + DAY),
    usedAt:          null,
    ...over,
  })
}

function seed() {
  h.db.partnerApps.clear()
  h.db.policies.clear()
  h.db.vendors.length = h.db.apiKeys.length = h.db.sessions.length = 0
  h.db.claims.length = h.db.events.length = h.db.links.length = h.db.tokens.length = 0

  h.db.partnerApps.set('pa_youcan', { name: 'YouCan', status: 'APPROVED' })
  h.db.vendors.push(
    { id: 'v_atlas', userId: 'u_atlas', companyName: 'Boutique Atlas', website: null, status: 'APPROVED', vendorCategories: [] },
    { id: 'v_other', userId: 'u_other', companyName: 'Autre Boutique', website: null, status: 'APPROVED', vendorCategories: [] },
  )
  h.db.apiKeys.push({ id: 'k_youcan', vendorId: 'v_atlas', isActive: true, partnerAppId: 'pa_youcan' })
  addSession()

  const old = new Date(Date.now() - 10 * DAY)
  h.db.links.push(
    // Comptes du vendeur Atlas : le seul actif et hors pause doit recevoir.
    { id: 'l_atlas',   role: 'VENDOR', vendorId: 'v_atlas', userId: 'u_atlas', claimId: null, chatId: '1001', revokedAt: null, pausedUntil: null, createdAt: old, lastActiveAt: old },
    { id: 'l_revoked', role: 'VENDOR', vendorId: 'v_atlas', userId: 'u_atlas', claimId: null, chatId: '1002', revokedAt: old,  pausedUntil: null, createdAt: old, lastActiveAt: old },
    { id: 'l_paused',  role: 'VENDOR', vendorId: 'v_atlas', userId: 'u_atlas', claimId: null, chatId: '1003', revokedAt: null, pausedUntil: new Date(Date.now() + DAY), createdAt: old, lastActiveAt: old },
    // Autre vendeur, et un client d'une autre réclamation : jamais destinataires.
    { id: 'l_other',   role: 'VENDOR', vendorId: 'v_other', userId: 'u_other', claimId: null, chatId: '9001', revokedAt: null, pausedUntil: null, createdAt: old, lastActiveAt: old },
    { id: 'l_cust_x',  role: 'CUSTOMER', vendorId: null, userId: null, claimId: 'claim_autre', chatId: '7001', revokedAt: null, pausedUntil: null, createdAt: old, lastActiveAt: new Date() },
  )
}

// ── Outils ──────────────────────────────────────────────────────────────────

async function flush() {
  while (h.pending.length > 0) await h.pending.shift()
}

async function submit(token = 'ret_youcan_1', answers: Record<string, unknown> = ANSWERS) {
  const res = await submitReturnRoute(new NextRequest('http://localhost:3001/api/v1/returns', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'X-Return-Token': token, 'x-forwarded-for': '203.0.113.7' },
    body:    JSON.stringify({ data_consent: true, answers }),
  }))
  await flush()
  return { status: res.status, body: await res.json() }
}

interface SentMessage {
  bot:    'vendor' | 'customer'
  method: string
  body:   {
    chat_id: string
    text: string
    parse_mode: string
    reply_markup?: { inline_keyboard: { text: string; url?: string }[][] }
  }
}

function sent(): SentMessage[] {
  return h.fetch.mock.calls.map((call) => {
    const [url, init] = call as [string, { body: string }]
    expect(url.startsWith('https://api.telegram.org/bot')).toBe(true)
    return {
      bot:    url.includes(VENDOR_TOKEN) ? 'vendor' : 'customer',
      method: url.split('/').pop()!,
      body:   JSON.parse(init.body),
    }
  })
}

/** Le HTML Telegram reste valide : seules nos balises, aucun « & » nu. */
function expectSafeTelegramHtml(text: string) {
  for (const tag of text.match(/<[^>]*>/g) ?? []) expect(tag).toMatch(/^<\/?(b|i|code)>$/)
  expect(text).not.toMatch(/&(?!amp;|lt;|gt;)/)
  expect(text).not.toMatch(/<(?!\/?(b|i|code)>)/)
}

function telegramStart(chatId: number, payload: string) {
  return handleTelegramUpdate('customer', {
    update_id: 1,
    message: { chat: { id: chatId, type: 'private' }, from: { id: chatId, first_name: 'Sara' }, text: `/start ${payload}` },
  })
}

async function decide(claimId: string, status: 'APPROVED' | 'REJECTED', aiDecision: string, note?: string) {
  const res = await decideClaimRoute(
    new NextRequest(`http://localhost:3001/api/claims/${claimId}`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ status, aiDecision, ...(note ? { note } : {}) }),
    }),
    { params: Promise.resolve({ claimId }) },
  )
  await flush()
  return res
}

let messageId = 0

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of Object.keys(h.env)) delete h.env[k]
  Object.assign(h.env, { NEXT_PUBLIC_BASE_URL: BASE_URL, ML_ENABLED: 'false', NODE_ENV: 'test' })
  configureTelegram()
  seed()
  h.pending.length = 0
  h.sendEmail.mockResolvedValue(undefined)
  h.logNotification.mockResolvedValue(undefined)
  h.session.mockResolvedValue({ user: { id: 'u_atlas', role: 'VENDOR', email: 'atlas@boutique.dz' } })
  h.fetch.mockImplementation(async () => ({
    ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: ++messageId } }),
  }))
  vi.stubGlobal('fetch', h.fetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// ── Vendeur ─────────────────────────────────────────────────────────────────

describe('réclamation YouCan — Telegram du vendeur', () => {
  it('la soumission crée la réclamation YouCan (HOSTED_PAGE, clé du partenaire, canal « YouCan »)', async () => {
    const { status, body } = await submit()

    expect(status).toBe(201)
    expect(h.db.claims).toHaveLength(1)
    const claim = h.db.claims[0]
    expect(claim).toMatchObject({
      id: body.claimId, orderId: 'YC-001-1', vendorId: 'v_atlas', apiKeyId: 'k_youcan', source: 'HOSTED_PAGE', status: 'PENDING',
    })
    // Le panneau admin l'attribue bien à YouCan.
    const channels = await loadClaimChannels([{ id: claim.id as string, apiKeyId: claim.apiKeyId as string }])
    expect(channels.get(claim.id as string)).toEqual({ key: 'partner:pa_youcan', label: 'YouCan' })
  })

  it('1–3. UNE notification, au seul compte Telegram actif de CE vendeur, avec commande, client, produit, motif et « Examiner »', async () => {
    const { body } = await submit()

    expect(telegramNotifyVendorNewClaim).toHaveBeenCalledTimes(1)
    expect(telegramNotifyVendorNewClaim).toHaveBeenCalledWith(body.claimId, { autoApplied: false })

    const msgs = sent()
    expect(msgs).toHaveLength(1)
    const [msg] = msgs
    expect(msg).toMatchObject({ bot: 'vendor', method: 'sendMessage' })
    expect(msg.body.chat_id).toBe('1001')                  // ni 1002 (révoqué), ni 1003 (en pause), ni 9001 (autre vendeur), ni 7001 (client)
    expect(msg.body.parse_mode).toBe('HTML')

    const text = msg.body.text
    expect(text).toContain('Commande : <b>YC-001-1</b>')
    expect(text).toContain(`Client : ${SAFE_NAME}`)
    expect(text).toContain(`Produit : ${SAFE_PRODUCT}`)
    expect(text).toContain('Motif : Produit défectueux')
    expect(text).toContain('Demande : Remboursement')
    expect(text).toContain('Boutique Atlas')

    const buttons = msg.body.reply_markup!.inline_keyboard.flat()
    expect(buttons).toContainEqual({ text: 'مراجعة · Review · Examiner', url: `${BASE_URL}/dashboard/claims/${body.claimId}` })

    expect(h.logNotification).toHaveBeenCalledWith(expect.objectContaining({
      claimId: body.claimId, channel: 'TELEGRAM', kind: 'NEW_CLAIM', recipient: 'VENDOR', ok: true,
    }))
  })

  it('4a. réclamation hors délai (refus d’office) : rien au vendeur', async () => {
    h.db.policies.set('v_atlas', {
      id: 'pol', vendorId: 'v_atlas', maxClaimDays: 7, acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'],
      validationMode: 'MANUAL', nonRefundableCategories: [], exchangeOnlyCategories: [], acceptedReturnReasons: [],
      fraudScoreThreshold: 70, fraudReturnThreshold: 4, allowRefusalOnDelivery: false, partialRefundEnabled: false,
      partialRefundRules: null, processingDays: 5,
    })
    h.db.sessions[0].orderDate = isoDay(30 * DAY)

    const { status, body } = await submit()

    expect(status).toBe(201)
    expect(body.rejected).toBe(true)
    expect(h.db.claims[0]).toMatchObject({ policyRejected: true, status: 'REJECTED' })
    expect(sent().filter((m) => m.bot === 'vendor')).toEqual([])
  })

  it('4b. bot marchand non configuré : rien au vendeur, réclamation créée', async () => {
    configureTelegram({ vendor: false, customer: true })
    const { status } = await submit()
    expect(status).toBe(201)
    expect(h.db.claims).toHaveLength(1)
    expect(sent().filter((m) => m.bot === 'vendor')).toEqual([])
  })

  it('4c. vendeur sans compte Telegram lié (seulement révoqué ou d’un autre vendeur) : rien', async () => {
    h.db.links.splice(h.db.links.findIndex((l) => l.id === 'l_atlas'), 1)
    const { status } = await submit()
    expect(status).toBe(201)
    expect(sent().filter((m) => m.bot === 'vendor')).toEqual([])
  })

  it.each([
    ['erreur réseau', () => h.fetch.mockRejectedValue(Object.assign(new Error(`fetch failed ${VENDOR_TOKEN}`), { name: 'TypeError' }))],
    ['erreur 500',     () => h.fetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({ ok: false, error_code: 500, description: 'Internal' }) })],
  ])('5. panne de Telegram (%s) : la réclamation est créée quand même', async (_label, breakTelegram) => {
    breakTelegram()
    const { status, body } = await submit()

    expect(status).toBe(201)
    expect(body.success).toBe(true)
    expect(h.db.claims).toHaveLength(1)
    expect(h.db.claims[0]).toMatchObject({ orderId: 'YC-001-1', status: 'PENDING' })
    expect(h.db.sessions[0].usedAt).toBeInstanceOf(Date)
    expect(h.logNotification).toHaveBeenCalledWith(expect.objectContaining({ kind: 'NEW_CLAIM', ok: false }))
    // Le jeton du bot (présent dans l'adresse, donc dans l'erreur réseau) ne
    // finit ni dans les journaux ni dans le journal des notifications.
    const traces = JSON.stringify([
      ...Object.values(h.log).flatMap((fn) => fn.mock.calls),
      ...h.logNotification.mock.calls,
    ])
    expect(traces).not.toContain(VENDOR_TOKEN)
    expect(traces).not.toContain('VENDOR-BOT-TOKEN')
  })

  it('nom de client et de produit avec « < », « > », « & » : échappés, HTML Telegram intact', async () => {
    h.db.sessions[0].customerName = TRICKY_NAME
    h.db.sessions[0].productName  = TRICKY_PRODUCT

    await submit()

    const [msg] = sent()
    expect(msg.body.text).toContain('Client : Amine&lt;3 &amp; Co')
    expect(msg.body.text).toContain('Produit : Robe 2&gt;1 &amp; &lt;promo')
    expect(msg.body.text).not.toContain(TRICKY_NAME)
    expect(msg.body.text).not.toContain(TRICKY_PRODUCT)
    expectSafeTelegramHtml(msg.body.text)
  })
})

// ── Client ──────────────────────────────────────────────────────────────────

describe('réclamation YouCan — Telegram du client', () => {
  it('6a. bot client configuré : telegramUrl (t.me, bot client) renvoyé à la page de confirmation', async () => {
    const { body } = await submit()

    expect(body.telegramUrl).toMatch(/^https:\/\/t\.me\/FlowmerceRetoursBot\?start=fmg_[A-Za-z0-9_-]{43}$/)
    // Jeton client, limité à CETTE réclamation, stocké haché.
    expect(h.db.tokens).toHaveLength(1)
    expect(h.db.tokens[0]).toMatchObject({ role: 'CUSTOMER', claimId: body.claimId, vendorId: null, userId: null })
    expect(body.telegramUrl).not.toContain(h.db.tokens[0].tokenHash as string)
  })

  it('6b. bot client non configuré : pas de telegramUrl, aucun jeton', async () => {
    configureTelegram({ vendor: true, customer: false })
    const { status, body } = await submit()
    expect(status).toBe(201)
    expect(body).not.toHaveProperty('telegramUrl')
    expect(h.db.tokens).toEqual([])
  })

  it('6c. refus d’office sur la page hébergée : telegramUrl renvoyé ; en rejoignant le bot, le client reçoit le refus', async () => {
    h.db.policies.set('v_atlas', {
      id: 'pol', vendorId: 'v_atlas', maxClaimDays: 7, acceptedTypes: ['EXCHANGE', 'REFUND', 'REPAIR'],
      validationMode: 'MANUAL', nonRefundableCategories: [], exchangeOnlyCategories: [], acceptedReturnReasons: [],
      fraudScoreThreshold: 70, fraudReturnThreshold: 4, allowRefusalOnDelivery: false, partialRefundEnabled: false,
      partialRefundRules: null, processingDays: 5,
    })
    h.db.sessions[0].orderDate = isoDay(30 * DAY)
    const { body } = await submit()
    expect(body.rejected).toBe(true)
    expect(h.db.tokens).toHaveLength(1)
    expect(h.db.tokens[0]).toMatchObject({ role: 'CUSTOMER', claimId: body.claimId })

    await telegramStart(4242, new URL(body.telegramUrl).searchParams.get('start')!)

    const [msg] = sent().filter((m) => m.bot === 'customer')
    expect(msg.body.chat_id).toBe('4242')
    expect(msg.body.text).toContain('Demande non retenue')
  })

  it('7. en rejoignant le bot client, le client reçoit le statut de SA demande YouCan', async () => {
    const { body } = await submit()
    h.fetch.mockClear()

    const payload = new URL(body.telegramUrl).searchParams.get('start')!
    await telegramStart(4242, payload)

    const msgs = sent()
    expect(msgs).toHaveLength(1)
    const [msg] = msgs
    expect(msg).toMatchObject({ bot: 'customer', method: 'sendMessage' })
    expect(msg.body.chat_id).toBe('4242')
    expect(msg.body.text).toContain('Bienvenue ! Vous suivrez ici votre demande de retour pour la commande <b>YC-001-1</b>.')
    expect(msg.body.text).toContain('Statut : En cours de traitement')
    expect(msg.body.text).toContain('Bonjour Sara,')
    expect(msg.body.text).toContain('Boutique Atlas')
    expect(h.db.links.find((l) => l.chatId === '4242')).toMatchObject({ role: 'CUSTOMER', claimId: body.claimId })

    // Lien à usage unique : un second « Démarrer » avec le même jeton est refusé.
    h.fetch.mockClear()
    await telegramStart(5555, payload)
    expect(h.db.links.find((l) => l.chatId === '5555')).toBeUndefined()
    expect(sent()[0].body.text).not.toContain('YC-001-1')
  })

  it.each([
    ['APPROVED', 'Refund', 'Remboursement accordé'],
    ['REJECTED', 'Reject', 'Demande non retenue'],
  ] as const)('8. décision du vendeur (%s) : envoyée au seul compte du client de CETTE réclamation', async (status, decision, title) => {
    // Réclamation YouCan suivie sur Telegram par son client (4242)…
    const first = await submit()
    await telegramStart(4242, new URL(first.body.telegramUrl).searchParams.get('start')!)
    // …et une seconde réclamation YouCan du même vendeur, suivie par un autre client (4343).
    addSession({ token: 'ret_youcan_2', orderId: 'YC-001-2', customerName: 'Karim', customerEmail: 'karim@exemple.dz' })
    const second = await submit('ret_youcan_2')
    await telegramStart(4343, new URL(second.body.telegramUrl).searchParams.get('start')!)
    h.fetch.mockClear()

    const res = await decide(first.body.claimId, status, decision, 'Merci & à bientôt <3')
    expect(res.status).toBe(200)

    const toCustomers = sent().filter((m) => m.bot === 'customer')
    expect(toCustomers).toHaveLength(1)
    const [msg] = toCustomers
    expect(msg.body.chat_id).toBe('4242')            // ni 4343 (autre réclamation), ni 7001
    expect(msg.body.text).toContain('Votre réclamation pour la commande <b>YC-001-1</b> a été examinée.')
    expect(msg.body.text).toContain(`Décision : ${title}`)
    expect(msg.body.text).toContain('Merci &amp; à bientôt &lt;3')
    expect(msg.body.text).not.toContain('YC-001-2')
    expectSafeTelegramHtml(msg.body.text)
    expect(sent().filter((m) => m.bot === 'vendor')).toEqual([])
    expect(h.logNotification).toHaveBeenCalledWith(expect.objectContaining({
      claimId: first.body.claimId, channel: 'TELEGRAM', kind: 'DECISION', recipient: 'CUSTOMER', ok: true,
    }))
  })

  it('nom de client avec « < », « > », « & » : échappé dans le statut et la décision', async () => {
    h.db.sessions[0].customerName = TRICKY_NAME
    const { body } = await submit()
    h.fetch.mockClear()

    await telegramStart(4242, new URL(body.telegramUrl).searchParams.get('start')!)
    await decide(body.claimId, 'APPROVED', 'Refund')

    const toCustomer = sent().filter((m) => m.bot === 'customer')
    expect(toCustomer).toHaveLength(2)                // bienvenue + décision
    for (const msg of toCustomer) {
      expect(msg.body.text).toContain('Bonjour Amine&lt;3,')
      expect(msg.body.text).not.toContain('Amine<3')
      expectSafeTelegramHtml(msg.body.text)
    }
  })
})
