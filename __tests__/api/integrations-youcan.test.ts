// Liaison boutique YouCan ↔ compte Flowmerce : /api/v1/integrations/youcan.
//
// Prisma est remplacé par une petite base en mémoire (findUnique, create,
// updateMany) : les réponses reflètent ce qui a réellement été écrit. La vraie
// validateApiKey est utilisée, sur des clés factices fabriquées ici. Chaque
// appel porte le secret d'application, sauf dans les tests qui le retirent.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { hashApiKey } from '@/lib/utils'

// ─── Base en mémoire ────────────────────────────────────────────────────────

type Row = {
  id:              string
  platform:        'YOUCAN'
  externalStoreId: string
  storeName:       string | null
  storeDomain:     string | null
  vendorId:        string
  apiKeyId:        string | null
  status:          'ACTIVE' | 'DISCONNECTED'
  linkedAt:        Date
  disconnectedAt:  Date | null
  createdAt:       Date
  updatedAt:       Date
}

const rows: Row[] = []

const mockPrisma = {
  apiKey: {
    findUnique: vi.fn(),
    update:     vi.fn(),
  },
  storeIntegration: {
    findUnique: vi.fn(),
    create:     vi.fn(),
    update:     vi.fn(),
    updateMany: vi.fn(),
    upsert:     vi.fn(),
    delete:     vi.fn(),
    deleteMany: vi.fn(),
  },
  $transaction: vi.fn(),
}

const mockLog = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))

function findRow(where: any): Row | undefined {
  if (where.id) return rows.find((r) => r.id === where.id)
  const k = where.platform_externalStoreId
  return rows.find((r) => r.platform === k.platform && r.externalStoreId === k.externalStoreId)
}

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed on the fields: (`platform`,`externalStoreId`)',
    { code: 'P2002', clientVersion: 'test' },
  )
}

function installDb() {
  const si = mockPrisma.storeIntegration
  si.findUnique.mockReset().mockImplementation(async ({ where }: any) => {
    const row = findRow(where)
    return row ? { ...row } : null
  })
  si.create.mockReset().mockImplementation(async ({ data }: any) => {
    if (rows.some((r) => r.platform === data.platform && r.externalStoreId === data.externalStoreId)) {
      throw uniqueViolation()
    }
    const now = new Date()
    const row: Row = {
      id: `si_${rows.length + 1}`, storeName: null, storeDomain: null, apiKeyId: null,
      status: 'ACTIVE', linkedAt: now, disconnectedAt: null, createdAt: now, updatedAt: now,
      ...data,
    }
    rows.push(row)
    return { ...row }
  })
  si.updateMany.mockReset().mockImplementation(async ({ where, data }: any) => {
    const hit = rows.filter((r) => Object.entries(where).every(([k, v]) => (r as any)[k] === v))
    for (const r of hit) Object.assign(r, data, { updatedAt: new Date() })
    return { count: hit.length }
  })
  si.update.mockReset()
  si.upsert.mockReset()
  si.delete.mockReset()
  si.deleteMany.mockReset()
  mockPrisma.$transaction.mockReset().mockImplementation((cb: any) => cb(mockPrisma))
}

function addRow(partial: Partial<Row> & Pick<Row, 'externalStoreId' | 'vendorId'>): Row {
  const t = new Date('2026-12-01T10:00:00.000Z')
  const row: Row = {
    id: `si_${rows.length + 1}`, platform: 'YOUCAN', storeName: null, storeDomain: null, apiKeyId: null,
    status: 'ACTIVE', linkedAt: t, disconnectedAt: null, createdAt: t, updatedAt: t,
    ...partial,
  }
  rows.push(row)
  return row
}

// ─── Vendeurs et clés factices ──────────────────────────────────────────────
// Les clés sont fabriquées à l'exécution : aucune clé complète dans ce fichier.

const fakeKey = (c: string) => `flk_${c.repeat(43)}`

const VENDOR_A = { id: 'v_a', companyName: 'Boutique A',         status: 'APPROVED' }
const VENDOR_B = { id: 'v_b', companyName: 'Boutique B secrète', status: 'APPROVED' }
const VENDOR_C = { id: 'v_c', companyName: 'Boutique C',         status: 'PENDING'  }

const KEY_A       = fakeKey('a')
const KEY_A2      = fakeKey('d') // deuxième clé du vendeur A
const KEY_B       = fakeKey('b')
const KEY_C       = fakeKey('c')
const KEY_REVOKED = fakeKey('r') // clé désactivée du vendeur A
const KEY_UNKNOWN = fakeKey('u')
const ALL_KEYS    = [KEY_A, KEY_A2, KEY_B, KEY_C, KEY_REVOKED, KEY_UNKNOWN]

const KEYS = [
  { id: 'k_a',  raw: KEY_A,       vendor: VENDOR_A, isActive: true  },
  { id: 'k_a2', raw: KEY_A2,      vendor: VENDOR_A, isActive: true  },
  { id: 'k_b',  raw: KEY_B,       vendor: VENDOR_B, isActive: true  },
  { id: 'k_c',  raw: KEY_C,       vendor: VENDOR_C, isActive: true  },
  { id: 'k_r',  raw: KEY_REVOKED, vendor: VENDOR_A, isActive: false },
].map(({ id, raw, vendor, isActive }) => ({
  id, name: 'YouCan', key: hashApiKey(raw), keyPrefix: raw.slice(0, 12), isActive,
  lastUsedAt: null, createdAt: new Date(), vendorId: vendor.id,
  vendor: { ...vendor, returnPolicy: null },
}))

function installKeys() {
  mockPrisma.apiKey.findUnique.mockReset().mockImplementation(async ({ where }: any) =>
    KEYS.find((k) => k.key === where.key) ?? null,
  )
  mockPrisma.apiKey.update.mockReset().mockResolvedValue({})
}

// ─── Secret d'application ───────────────────────────────────────────────────
// Valeur factice de 43 caractères, comme celles que génère init-env.mjs.

const APP_SECRET = 'secret-app-youcan-test-0123456789-abcdefghi'
const ORIGINAL_APP_SECRET = process.env.YOUCAN_APP_SECRET

afterAll(() => {
  if (ORIGINAL_APP_SECRET === undefined) delete process.env.YOUCAN_APP_SECRET
  else process.env.YOUCAN_APP_SECRET = ORIGINAL_APP_SECRET
})

// ─── Appels ─────────────────────────────────────────────────────────────────

type Method = 'GET' | 'POST' | 'DELETE'

async function call(
  method: Method,
  opts: {
    key?: string
    viaHeader?: 'bearer' | 'x-api-key'
    /** En-tête x-flowmerce-app-secret : APP_SECRET par défaut, null pour l'omettre. */
    appSecret?: string | null
    query?: string
    body?: unknown
    rawBody?: string
  } = {},
) {
  const route = await import('@/app/api/v1/integrations/youcan/route')
  const headers: Record<string, string> = {}
  const appSecret = opts.appSecret === undefined ? APP_SECRET : opts.appSecret
  if (appSecret !== null) headers['x-flowmerce-app-secret'] = appSecret
  if (opts.key !== undefined) {
    if (opts.viaHeader === 'x-api-key') headers['x-api-key'] = opts.key
    else headers.authorization = `Bearer ${opts.key}`
  }
  let body: string | undefined
  if (opts.rawBody !== undefined) body = opts.rawBody
  else if (opts.body !== undefined) body = JSON.stringify(opts.body)
  if (body !== undefined) headers['content-type'] = 'application/json'

  const req = new NextRequest(`http://localhost:3001/api/v1/integrations/youcan${opts.query ?? ''}`, { method, headers, body })
  const res = await route[method](req)
  const text = await res.text()
  // Le secret d'application n'apparaît dans aucune réponse.
  expect(text).not.toContain(APP_SECRET)
  return { status: res.status, json: JSON.parse(text), retryAfter: res.headers.get('retry-after') }
}

/** Statut et corps seulement, pour les comparaisons exactes. */
const sj = ({ status, json }: { status: number; json: any }) => ({ status, json })

const post = async (key: string | undefined, body: unknown) => sj(await call('POST', { key, body }))
const get  = async (key: string | undefined, query: string) => sj(await call('GET', { key, query }))
const del  = async (key: string | undefined, query: string) => sj(await call('DELETE', { key, query }))

const NOT_LINKED = { error: 'Aucune liaison pour cette boutique', code: 'NOT_LINKED' }
const CONFLICT   = { error: 'Cette boutique est déjà liée à un autre compte Flowmerce', code: 'STORE_ALREADY_LINKED' }
const DB_DOWN    = { error: 'Service temporairement indisponible' }

function expectNoWrite() {
  const si = mockPrisma.storeIntegration
  for (const fn of [si.create, si.update, si.updateMany, si.upsert, si.delete, si.deleteMany]) {
    expect(fn).not.toHaveBeenCalled()
  }
}

/** Ni la base ni validateApiKey (qui lit apiKey.findUnique) n'ont été sollicitées. */
function expectNoPrismaCall() {
  expect(mockPrisma.$transaction).not.toHaveBeenCalled()
  for (const fn of [...Object.values(mockPrisma.apiKey), ...Object.values(mockPrisma.storeIntegration)]) {
    expect(fn).not.toHaveBeenCalled()
  }
}

const isIso = (s: unknown) => typeof s === 'string' && new Date(s).toISOString() === s

beforeEach(() => {
  rows.length = 0
  vi.clearAllMocks()
  installDb()
  installKeys()
  process.env.YOUCAN_APP_SECRET = APP_SECRET
})

afterEach(() => {
  // Une ligne n'est jamais supprimée, quelle que soit la route.
  expect(mockPrisma.storeIntegration.delete).not.toHaveBeenCalled()
  expect(mockPrisma.storeIntegration.deleteMany).not.toHaveBeenCalled()

  // Ni clé brute ni secret d'application dans les logs.
  for (const fn of Object.values(mockLog)) {
    const logged = JSON.stringify(fn.mock.calls)
    expect(logged).not.toContain('flk_')
    for (const k of ALL_KEYS) expect(logged).not.toContain(k)
    expect(logged).not.toContain(APP_SECRET)
  }
})

// ─── Secret d'application ───────────────────────────────────────────────────

const APP_NOT_CONFIGURED = { error: 'Intégration YouCan non configurée', code: 'APP_NOT_CONFIGURED' }
const APP_UNAUTHORIZED   = { error: 'Application non autorisée', code: 'APP_UNAUTHORIZED' }

describe.each<Method>(['GET', 'POST', 'DELETE'])('secret d’application, %s', (method) => {
  // Requête par ailleurs valide : bonne clé, slug valide, corps valide.
  const valid = { key: KEY_A, query: '?storeSlug=test-shop', body: method === 'POST' ? { storeSlug: 'test-shop' } : undefined }

  it('secret serveur absent → 503 APP_NOT_CONFIGURED, sans aucun appel Prisma', async () => {
    delete process.env.YOUCAN_APP_SECRET
    const res = await call(method, valid)
    expect(res).toEqual({ status: 503, json: APP_NOT_CONFIGURED, retryAfter: '30' })
    expectNoPrismaCall()
    expect(mockLog.error).toHaveBeenCalledWith('integrations.youcan.app_secret_not_configured', { method })
  })

  it('secret serveur vide → 503', async () => {
    process.env.YOUCAN_APP_SECRET = ''
    const res = await call(method, { ...valid, appSecret: '' })
    expect(res).toEqual({ status: 503, json: APP_NOT_CONFIGURED, retryAfter: '30' })
    expectNoPrismaCall()
  })

  it('secret serveur de moins de 32 caractères → 503, même avec l’en-tête identique', async () => {
    const short = APP_SECRET.slice(0, 31)
    process.env.YOUCAN_APP_SECRET = short
    const res = await call(method, { ...valid, appSecret: short })
    expect(res).toEqual({ status: 503, json: APP_NOT_CONFIGURED, retryAfter: '30' })
    expectNoPrismaCall()
    expect(JSON.stringify(mockLog.error.mock.calls)).not.toContain(short)
  })

  it('en-tête absent → 401 APP_UNAUTHORIZED, sans aucun appel Prisma', async () => {
    const res = sj(await call(method, { ...valid, appSecret: null }))
    expect(res).toEqual({ status: 401, json: APP_UNAUTHORIZED })
    expectNoPrismaCall()
  })

  const last = APP_SECRET.at(-1)
  it.each([
    ['vide',                          ''],
    ['autre valeur, même longueur',   'x'.repeat(APP_SECRET.length)],
    ['un caractère de plus',          `${APP_SECRET}x`],
    ['un caractère de moins',         APP_SECRET.slice(0, -1)],
    ['dernier caractère changé',      `${APP_SECRET.slice(0, -1)}${last === 'a' ? 'b' : 'a'}`],
    ['premier caractère changé',      `X${APP_SECRET.slice(1)}`],
    ['casse différente',              APP_SECRET.toUpperCase()],
  ])('en-tête faux (%s) → 401, sans aucun appel Prisma', async (_label, appSecret) => {
    const res = sj(await call(method, { ...valid, appSecret }))
    expect(res).toEqual({ status: 401, json: APP_UNAUTHORIZED })
    expectNoPrismaCall()
  })

  it('mauvais en-tête + clé flk_ valide → 401 APP_UNAUTHORIZED, jamais un message de clé', async () => {
    const res = sj(await call(method, { ...valid, appSecret: 'x'.repeat(43) }))
    expect(res).toEqual({ status: 401, json: APP_UNAUTHORIZED })
    expect(res.json.error).not.toBe('Clé API invalide ou révoquée')
    expectNoPrismaCall()
  })

  it('mauvais en-tête + clé inconnue → même réponse qu’avec une clé valide', async () => {
    const withValidKey   = sj(await call(method, { ...valid, appSecret: 'x'.repeat(43) }))
    const withUnknownKey = sj(await call(method, { ...valid, key: KEY_UNKNOWN, appSecret: 'x'.repeat(43) }))
    const withoutKey     = sj(await call(method, { ...valid, key: undefined, appSecret: 'x'.repeat(43) }))
    expect(withUnknownKey).toEqual(withValidKey)
    expect(withoutKey).toEqual(withValidKey)
    expectNoPrismaCall()
  })

  it('bon en-tête → la requête passe au contrôle de la clé', async () => {
    const res = await call(method, valid)
    expect([200, 201, 404]).toContain(res.status)
    expect(mockPrisma.apiKey.findUnique).toHaveBeenCalledTimes(1)
  })
})

it('le secret serveur est relu à chaque requête', async () => {
  expect((await get(KEY_A, '?storeSlug=test-shop')).status).toBe(404)
  delete process.env.YOUCAN_APP_SECRET
  expect((await get(KEY_A, '?storeSlug=test-shop')).status).toBe(503)
  process.env.YOUCAN_APP_SECRET = `${APP_SECRET}-rotation`
  expect((await get(KEY_A, '?storeSlug=test-shop')).status).toBe(401)
})

// ─── Authentification ───────────────────────────────────────────────────────

describe('authentification', () => {
  it.each<Method>(['GET', 'POST', 'DELETE'])('%s sans clé → 401', async (method) => {
    const res = sj(await call(method, { query: '?storeSlug=test-shop', body: method === 'POST' ? { storeSlug: 'test-shop' } : undefined }))
    expect(res).toEqual({ status: 401, json: { error: 'Clé API manquante' } })
    expect(mockPrisma.storeIntegration.findUnique).not.toHaveBeenCalled()
    expectNoWrite()
  })

  it('clé inconnue → 401', async () => {
    const res = await post(KEY_UNKNOWN, { storeSlug: 'test-shop' })
    expect(res).toEqual({ status: 401, json: { error: 'Clé API invalide ou révoquée' } })
    expectNoWrite()
  })

  it('clé désactivée → 401', async () => {
    const res = await post(KEY_REVOKED, { storeSlug: 'test-shop' })
    expect(res).toEqual({ status: 401, json: { error: 'Clé API invalide ou révoquée' } })
    expectNoWrite()
  })

  it('vendeur PENDING → 403', async () => {
    const res = await post(KEY_C, { storeSlug: 'test-shop' })
    expect(res).toEqual({ status: 403, json: { error: 'Compte vendeur non approuvé' } })
    expectNoWrite()
  })

  it('erreur de base pendant la validation de la clé → 503', async () => {
    mockPrisma.apiKey.findUnique.mockRejectedValueOnce(new Error('connexion perdue'))
    const res = await post(KEY_A, { storeSlug: 'test-shop' })
    expect(res).toEqual({ status: 503, json: DB_DOWN })
    expectNoWrite()
  })

  it('accepte la clé dans l’en-tête x-api-key', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_b' })
    const res = await call('GET', { key: KEY_B, viaHeader: 'x-api-key', query: '?storeSlug=test-shop' })
    expect(res.status).toBe(200)
    expect(res.json.vendor).toEqual({ companyName: 'Boutique B secrète' })
  })

  it('met à jour lastUsedAt de la clé utilisée', async () => {
    await post(KEY_A, { storeSlug: 'test-shop' })
    expect(mockPrisma.apiKey.update).toHaveBeenCalledWith({
      where: { id: 'k_a' },
      data:  { lastUsedAt: expect.any(Date) },
    })
  })

  it('un échec de lastUsedAt ne change pas la réponse', async () => {
    mockPrisma.apiKey.update.mockRejectedValueOnce(new Error('timeout'))
    const res = await post(KEY_A, { storeSlug: 'test-shop' })
    expect(res.status).toBe(201)
  })
})

// ─── POST ───────────────────────────────────────────────────────────────────

describe('POST /api/v1/integrations/youcan', () => {
  it('nouvelle liaison → 201 ; le vendeur et la clé viennent de la clé API', async () => {
    const res = await post(KEY_A, { storeSlug: 'test-shop', storeName: '  Ma boutique  ', storeDomain: 'test-shop.youcan.shop' })

    expect(res.status).toBe(201)
    expect(res.json).toEqual({
      integration: {
        platform:       'YOUCAN',
        storeSlug:      'test-shop',
        storeName:      'Ma boutique',
        storeDomain:    'test-shop.youcan.shop',
        status:         'ACTIVE',
        linkedAt:       expect.any(String),
        disconnectedAt: null,
      },
      vendor: { companyName: 'Boutique A' },
    })
    expect(isIso(res.json.integration.linkedAt)).toBe(true)

    expect(mockPrisma.storeIntegration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ platform: 'YOUCAN', externalStoreId: 'test-shop', vendorId: 'v_a', apiKeyId: 'k_a', status: 'ACTIVE' }),
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ vendorId: 'v_a', apiKeyId: 'k_a', status: 'ACTIVE' })
    expect(mockLog.info).toHaveBeenCalledWith('integrations.youcan.linked', { vendorId: 'v_a', storeSlug: 'test-shop' })
  })

  it('sans storeName ni storeDomain → null', async () => {
    const res = await post(KEY_A, { storeSlug: 'test-shop' })
    expect(res.status).toBe(201)
    expect(res.json.integration).toMatchObject({ storeName: null, storeDomain: null })
  })

  it('accepte un slug de 100 caractères et storeName / storeDomain à null', async () => {
    const slug = 'a'.repeat(100)
    const res = await post(KEY_A, { storeSlug: slug, storeName: null, storeDomain: null })
    expect(res.status).toBe(201)
    expect(res.json.integration.storeSlug).toBe(slug)
  })

  it('vendorId dans le corps → 400, rien n’est lu ni écrit', async () => {
    const res = await post(KEY_A, { storeSlug: 'test-shop', vendorId: 'v_b' })
    expect(res).toEqual({ status: 400, json: { error: 'Champ non autorisé : vendorId', code: 'INVALID_BODY' } })
    expect(mockPrisma.storeIntegration.findUnique).not.toHaveBeenCalled()
    expectNoWrite()
  })

  it('plusieurs clés inconnues → 400, toutes nommées', async () => {
    const res = await post(KEY_A, { storeSlug: 'test-shop', vendorId: 'v_b', status: 'ACTIVE' })
    expect(res.status).toBe(400)
    expect(res.json).toEqual({ error: 'Champs non autorisés : vendorId, status', code: 'INVALID_BODY' })
  })

  it('JSON invalide → 400', async () => {
    const res = sj(await call('POST', { key: KEY_A, rawBody: '{"storeSlug": "test-shop"' }))
    expect(res).toEqual({ status: 400, json: { error: "Le corps de la requête n'est pas un JSON valide", code: 'INVALID_BODY' } })
    expectNoWrite()
  })

  it('corps vide → 400', async () => {
    const res = await call('POST', { key: KEY_A })
    expect(res.status).toBe(400)
    expect(res.json.code).toBe('INVALID_BODY')
  })

  it.each([['un tableau', []], ['null', null], ['une chaîne', 'test-shop']])('corps JSON %s → 400', async (_label, body) => {
    const res = await post(KEY_A, body)
    expect(res).toEqual({ status: 400, json: { error: 'Le corps de la requête doit être un objet JSON', code: 'INVALID_BODY' } })
  })

  it('slug manquant → 400', async () => {
    const res = await post(KEY_A, { storeName: 'Ma boutique' })
    expect(res).toEqual({ status: 400, json: { error: 'Champ obligatoire manquant : storeSlug', code: 'INVALID_BODY' } })
    expectNoWrite()
  })

  it('slug qui n’est pas une chaîne → 400', async () => {
    const res = await post(KEY_A, { storeSlug: 42 })
    expect(res).toEqual({ status: 400, json: { error: 'storeSlug doit être une chaîne de caractères', code: 'INVALID_BODY' } })
  })

  it.each([
    ['majuscules',            'Test-Shop'],
    ['espace',                'test shop'],
    ['plus de 100 caractères', 'a'.repeat(101)],
    ['vide',                  ''],
    ['premier caractère « - »', '-shop'],
    ['point',                 'shop.youcan'],
  ])('slug invalide (%s) → 400', async (_label, storeSlug) => {
    const res = await post(KEY_A, { storeSlug })
    expect(res.status).toBe(400)
    expect(res.json.code).toBe('INVALID_BODY')
    expect(res.json.error).toMatch(/^storeSlug invalide/)
    expectNoWrite()
  })

  it.each([
    ['storeName vide',             { storeName: '   ' },              'storeName ne peut pas être vide'],
    ['storeName trop long',        { storeName: 'x'.repeat(201) },    'storeName ne peut pas dépasser 200 caractères'],
    ['storeName nombre',           { storeName: 12 },                 'storeName doit être une chaîne de caractères ou null'],
    ['storeDomain vide',           { storeDomain: '' },               'storeDomain ne peut pas être vide'],
    ['storeDomain trop long',      { storeDomain: 'a'.repeat(254) },  'storeDomain ne peut pas dépasser 253 caractères'],
    ['storeDomain avec « / »',     { storeDomain: 'shop.com/x' },     'storeDomain invalide : seuls les lettres, les chiffres, « . » et « - » sont acceptés'],
    ['storeDomain avec un espace', { storeDomain: 'shop .com' },      'storeDomain invalide : seuls les lettres, les chiffres, « . » et « - » sont acceptés'],
  ])('%s → 400', async (_label, extra, error) => {
    const res = await post(KEY_A, { storeSlug: 'test-shop', ...extra })
    expect(res).toEqual({ status: 400, json: { error, code: 'INVALID_BODY' } })
    expectNoWrite()
  })

  it('même vendeur déjà ACTIVE → 200 ; apiKeyId = clé utilisée, linkedAt inchangé', async () => {
    const before = addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', apiKeyId: 'k_a', storeName: 'Ancien nom', storeDomain: 'old.youcan.shop' })
    const linkedAt = before.linkedAt.toISOString()

    const res = await post(KEY_A2, { storeSlug: 'test-shop', storeName: 'Nouveau nom' })

    expect(res.status).toBe(200)
    expect(res.json.integration).toEqual({
      platform: 'YOUCAN', storeSlug: 'test-shop', storeName: 'Nouveau nom', storeDomain: 'old.youcan.shop',
      status: 'ACTIVE', linkedAt, disconnectedAt: null,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ apiKeyId: 'k_a2', vendorId: 'v_a', storeName: 'Nouveau nom', storeDomain: 'old.youcan.shop' })
    expect(mockPrisma.storeIntegration.create).not.toHaveBeenCalled()
  })

  it('même vendeur, même requête deux fois → 201 puis 200', async () => {
    const first  = await post(KEY_A, { storeSlug: 'test-shop' })
    const second = await post(KEY_A, { storeSlug: 'test-shop' })
    expect(first.status).toBe(201)
    expect(second.status).toBe(200)
    expect(second.json.integration.linkedAt).toBe(first.json.integration.linkedAt)
    expect(rows).toHaveLength(1)
  })

  it('autre vendeur ACTIVE → 409 STORE_ALREADY_LINKED, aucune écriture', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_b', apiKeyId: 'k_b', storeName: 'Nom de B' })
    const snapshot = { ...rows[0] }

    const res = await post(KEY_A, { storeSlug: 'test-shop', storeName: 'Nom de A' })

    expect(res).toEqual({ status: 409, json: CONFLICT })
    expectNoWrite()
    expect(rows).toEqual([snapshot])
    expect(JSON.stringify(res.json)).not.toContain('Boutique B')
  })

  it('ligne DISCONNECTED d’un autre vendeur → 201, la même ligne est réattribuée', async () => {
    const disconnectedAt = new Date('2026-12-05T08:00:00.000Z')
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_b', apiKeyId: 'k_b', status: 'DISCONNECTED', disconnectedAt, storeName: 'Nom de B' })

    const res = await post(KEY_A, { storeSlug: 'test-shop', storeDomain: 'test-shop.youcan.shop' })

    expect(res.status).toBe(201)
    expect(res.json).toEqual({
      integration: {
        platform: 'YOUCAN', storeSlug: 'test-shop', storeName: 'Nom de B', storeDomain: 'test-shop.youcan.shop',
        status: 'ACTIVE', linkedAt: expect.any(String), disconnectedAt: null,
      },
      vendor: { companyName: 'Boutique A' },
    })
    expect(res.json.integration.linkedAt).not.toBe('2026-12-01T10:00:00.000Z')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'si_1', vendorId: 'v_a', apiKeyId: 'k_a', status: 'ACTIVE', disconnectedAt: null })
    expect(mockPrisma.storeIntegration.create).not.toHaveBeenCalled()
    expect(mockLog.info).toHaveBeenCalledWith('integrations.youcan.relinked', {
      storeSlug: 'test-shop', previousVendorId: 'v_b', vendorId: 'v_a',
    })
  })

  it('ligne DISCONNECTED du même vendeur → 201', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', apiKeyId: 'k_a', status: 'DISCONNECTED', disconnectedAt: new Date('2026-12-05T08:00:00.000Z') })

    const res = await post(KEY_A2, { storeSlug: 'test-shop' })

    expect(res.status).toBe(201)
    expect(res.json.integration).toMatchObject({ status: 'ACTIVE', disconnectedAt: null })
    expect(rows[0]).toMatchObject({ vendorId: 'v_a', apiKeyId: 'k_a2', status: 'ACTIVE', disconnectedAt: null })
    expect(mockLog.info).toHaveBeenCalledWith('integrations.youcan.relinked', {
      storeSlug: 'test-shop', previousVendorId: 'v_a', vendorId: 'v_a',
    })
  })

  describe('liaisons simultanées', () => {
    it('P2002, ligne créée par un autre vendeur → 409', async () => {
      // La lecture de la transaction ne voit pas encore la ligne de B : la
      // création échoue sur l'unicité, puis la relecture la trouve.
      addRow({ externalStoreId: 'test-shop', vendorId: 'v_b', apiKeyId: 'k_b' })
      mockPrisma.storeIntegration.findUnique.mockResolvedValueOnce(null)

      const res = await post(KEY_A, { storeSlug: 'test-shop' })

      expect(res).toEqual({ status: 409, json: CONFLICT })
      expect(mockPrisma.storeIntegration.create).toHaveBeenCalledTimes(1)
      expect(rows).toHaveLength(1)
      expect(rows[0].vendorId).toBe('v_b')
    })

    it('P2002, ligne créée par le même vendeur → 200', async () => {
      addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', apiKeyId: 'k_a' })
      mockPrisma.storeIntegration.findUnique.mockResolvedValueOnce(null)

      const res = await post(KEY_A, { storeSlug: 'test-shop' })

      expect(res.status).toBe(200)
      expect(res.json.integration).toMatchObject({ storeSlug: 'test-shop', status: 'ACTIVE' })
      expect(res.json.vendor).toEqual({ companyName: 'Boutique A' })
    })

    it('reprise d’une ligne DISCONNECTED déjà reprise par un autre vendeur → 409', async () => {
      addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', status: 'DISCONNECTED', disconnectedAt: new Date() })
      // Entre la lecture et l'écriture, B reprend la ligne : la mise à jour,
      // conditionnée à DISCONNECTED, ne touche plus rien.
      mockPrisma.storeIntegration.updateMany.mockImplementationOnce(async () => {
        Object.assign(rows[0], { vendorId: 'v_b', apiKeyId: 'k_b', status: 'ACTIVE', disconnectedAt: null })
        return { count: 0 }
      })

      const res = await post(KEY_A, { storeSlug: 'test-shop' })

      expect(res).toEqual({ status: 409, json: CONFLICT })
      expect(rows[0]).toMatchObject({ vendorId: 'v_b', apiKeyId: 'k_b' })
    })
  })

  it('erreur de base → 503, logué sans la clé', async () => {
    mockPrisma.storeIntegration.findUnique.mockRejectedValueOnce(new Error('connexion perdue'))

    const res = await post(KEY_A, { storeSlug: 'test-shop' })

    expect(res).toEqual({ status: 503, json: DB_DOWN })
    expect(mockLog.error).toHaveBeenCalledWith('integrations.youcan.db_error', {
      op: 'link', vendorId: 'v_a', storeSlug: 'test-shop', err: 'connexion perdue',
    })
  })
})

// ─── GET ────────────────────────────────────────────────────────────────────

describe('GET /api/v1/integrations/youcan', () => {
  it('sa ligne ACTIVE → 200', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', storeName: 'Ma boutique', storeDomain: 'test-shop.youcan.shop' })

    const res = await get(KEY_A, '?storeSlug=test-shop')

    expect(res).toEqual({
      status: 200,
      json: {
        integration: {
          platform: 'YOUCAN', storeSlug: 'test-shop', storeName: 'Ma boutique', storeDomain: 'test-shop.youcan.shop',
          status: 'ACTIVE', linkedAt: '2026-12-01T10:00:00.000Z', disconnectedAt: null,
        },
        vendor: { companyName: 'Boutique A' },
      },
    })
    expectNoWrite()
  })

  it('sa ligne DISCONNECTED → 200', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', status: 'DISCONNECTED', disconnectedAt: new Date('2026-12-05T08:00:00.000Z') })

    const res = await get(KEY_A, '?storeSlug=test-shop')

    expect(res.status).toBe(200)
    expect(res.json.integration).toMatchObject({ status: 'DISCONNECTED', disconnectedAt: '2026-12-05T08:00:00.000Z' })
  })

  it('ligne d’un autre vendeur → 404, sans rien révéler de l’autre vendeur', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_b', storeName: 'Nom de B', storeDomain: 'b.youcan.shop' })

    const res = await get(KEY_A, '?storeSlug=test-shop')
    const none = await get(KEY_A, '?storeSlug=autre-boutique')

    expect(res).toEqual({ status: 404, json: NOT_LINKED })
    expect(res).toEqual(none) // même réponse qu'une boutique inconnue
    const text = JSON.stringify(res.json)
    for (const secret of ['v_b', 'Boutique B', 'Nom de B', 'b.youcan.shop']) expect(text).not.toContain(secret)
  })

  it('aucune ligne → 404', async () => {
    const res = await get(KEY_A, '?storeSlug=test-shop')
    expect(res).toEqual({ status: 404, json: NOT_LINKED })
  })

  it('slug absent → 400', async () => {
    const res = await get(KEY_A, '')
    expect(res).toEqual({ status: 400, json: { error: 'Paramètre obligatoire manquant : storeSlug', code: 'INVALID_QUERY' } })
    expect(mockPrisma.storeIntegration.findUnique).not.toHaveBeenCalled()
  })

  it('slug invalide → 400', async () => {
    const res = await get(KEY_A, '?storeSlug=Test%20Shop')
    expect(res.status).toBe(400)
    expect(res.json.code).toBe('INVALID_QUERY')
    expect(res.json.error).toMatch(/^storeSlug invalide/)
  })

  it('erreur de base → 503', async () => {
    mockPrisma.storeIntegration.findUnique.mockRejectedValueOnce(new Error('connexion perdue'))
    const res = await get(KEY_A, '?storeSlug=test-shop')
    expect(res).toEqual({ status: 503, json: DB_DOWN })
  })
})

// ─── DELETE ─────────────────────────────────────────────────────────────────

describe('DELETE /api/v1/integrations/youcan', () => {
  it('sa ligne → 200 DISCONNECTED avec disconnectedAt ; la ligne reste en base', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', apiKeyId: 'k_a' })

    const res = await del(KEY_A, '?storeSlug=test-shop')

    expect(res.status).toBe(200)
    expect(res.json).toEqual({
      integration: {
        platform: 'YOUCAN', storeSlug: 'test-shop', storeName: null, storeDomain: null,
        status: 'DISCONNECTED', linkedAt: '2026-12-01T10:00:00.000Z', disconnectedAt: expect.any(String),
      },
      vendor: { companyName: 'Boutique A' },
    })
    expect(isIso(res.json.integration.disconnectedAt)).toBe(true)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'DISCONNECTED', vendorId: 'v_a' })
    expect(mockPrisma.storeIntegration.delete).not.toHaveBeenCalled()
    expect(mockPrisma.storeIntegration.deleteMany).not.toHaveBeenCalled()
    expect(mockLog.info).toHaveBeenCalledWith('integrations.youcan.unlinked', { vendorId: 'v_a', storeSlug: 'test-shop' })
  })

  it('déjà DISCONNECTED → 200, disconnectedAt inchangé', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_a', status: 'DISCONNECTED', disconnectedAt: new Date('2026-12-05T08:00:00.000Z') })

    const res = await del(KEY_A, '?storeSlug=test-shop')

    expect(res.status).toBe(200)
    expect(res.json.integration).toMatchObject({ status: 'DISCONNECTED', disconnectedAt: '2026-12-05T08:00:00.000Z' })
    expect(rows[0].disconnectedAt?.toISOString()).toBe('2026-12-05T08:00:00.000Z')
    expectNoWrite()
  })

  it('deux fois de suite → 200 puis 200, même disconnectedAt', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_a' })
    const first  = await del(KEY_A, '?storeSlug=test-shop')
    const second = await del(KEY_A, '?storeSlug=test-shop')
    expect([first.status, second.status]).toEqual([200, 200])
    expect(second.json.integration.disconnectedAt).toBe(first.json.integration.disconnectedAt)
  })

  it('ligne d’un autre vendeur → 404, la ligne n’est pas touchée', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_b' })
    const snapshot = { ...rows[0] }

    const res = await del(KEY_A, '?storeSlug=test-shop')

    expect(res).toEqual({ status: 404, json: NOT_LINKED })
    expectNoWrite()
    expect(rows).toEqual([snapshot])
  })

  it('aucune ligne → 404', async () => {
    const res = await del(KEY_A, '?storeSlug=test-shop')
    expect(res).toEqual({ status: 404, json: NOT_LINKED })
  })

  it('slug absent → 400', async () => {
    const res = await del(KEY_A, '')
    expect(res).toEqual({ status: 400, json: { error: 'Paramètre obligatoire manquant : storeSlug', code: 'INVALID_QUERY' } })
    expectNoWrite()
  })

  it('erreur de base → 503', async () => {
    addRow({ externalStoreId: 'test-shop', vendorId: 'v_a' })
    mockPrisma.storeIntegration.updateMany.mockRejectedValueOnce(new Error('connexion perdue'))
    const res = await del(KEY_A, '?storeSlug=test-shop')
    expect(res).toEqual({ status: 503, json: DB_DOWN })
    expect(mockLog.error).toHaveBeenCalledWith('integrations.youcan.db_error', expect.objectContaining({ op: 'unlink', vendorId: 'v_a', storeSlug: 'test-shop' }))
  })
})

// ─── Scénario complet ───────────────────────────────────────────────────────

it('scénario : A lie, B est refusé, A délie, B reprend la boutique', async () => {
  expect((await post(KEY_A, { storeSlug: 'test-shop' })).status).toBe(201)
  expect((await post(KEY_B, { storeSlug: 'test-shop' })).status).toBe(409)
  expect((await get(KEY_B, '?storeSlug=test-shop')).status).toBe(404)
  expect((await del(KEY_B, '?storeSlug=test-shop')).status).toBe(404)
  expect((await del(KEY_A, '?storeSlug=test-shop')).json.integration.status).toBe('DISCONNECTED')

  const relinked = await post(KEY_B, { storeSlug: 'test-shop' })
  expect(relinked.status).toBe(201)
  expect(relinked.json.vendor).toEqual({ companyName: 'Boutique B secrète' })

  expect((await get(KEY_A, '?storeSlug=test-shop')).status).toBe(404)
  expect((await get(KEY_B, '?storeSlug=test-shop')).json.integration.status).toBe('ACTIVE')
  expect(rows).toHaveLength(1)
  expect(rows[0].vendorId).toBe('v_b')
})
