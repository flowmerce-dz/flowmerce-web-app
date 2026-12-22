// Connexion des boutiques DZBuild : routes connect, callback et déconnexion.
// Vrai chiffrement et vraie logique OAuth ; seuls la session, la base (en
// mémoire) et l'appel HTTP à DZBuild sont simulés.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { NextRequest } from 'next/server'

interface Row {
  id: string; vendorId: string; storeId: string; storeName: string | null; installId: string
  accessToken: string | null; scopes: string[]; status: string; disconnectedAt: Date | null
  tokenRejectedAt?: Date | null; menuLinkUrl?: string | null; menuLinkAddedAt?: Date | null
}

const { mockEnv, mockLog, mockSession, mockRateLimit, db, vendors, prisma } = vi.hoisted(() => {
  const db: Row[] = []
  const vendors: Record<string, { id: string; status: string; rejectionReason: string | null }> = {}
  type Where = Partial<Row> & { OR?: Partial<Row>[] }
  const matches = (row: Row, where: Where): boolean => {
    const { OR, ...rest } = where
    return Object.entries(rest).every(([k, v]) => row[k as keyof Row] === v)
      && (!OR || OR.some((o) => matches(row, o)))
  }
  return {
    db, vendors,
    mockEnv: {} as Record<string, unknown>,
    mockLog: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    mockSession: vi.fn(),
    mockRateLimit: vi.fn(),
    prisma: {
      vendor: { findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => vendors[where.userId] ?? null) },
      dzbuildConnection: {
        findFirst: vi.fn(async ({ where }: { where: Where }) => db.find((r) => matches(r, where)) ?? null),
        updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
          const hit = db.filter((r) => matches(r, where))
          hit.forEach((r) => Object.assign(r, data))
          return { count: hit.length }
        }),
        create: vi.fn(async ({ data }: { data: Omit<Row, 'id'> }) => {
          if (db.some((r) => r.storeId === data.storeId)) throw Object.assign(new Error('unique'), { code: 'P2002' })
          db.push({ id: `c_${data.storeId}`, ...data })
        }),
      },
    },
  }
})

vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))
vi.mock('@/lib/getSession', () => ({ getSessionFromRequest: mockSession, getSessionServer: mockSession }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mockRateLimit }))
vi.mock('@/lib/prisma', () => ({ prisma }))

import { GET as connect } from '@/app/api/integrations/dzbuild/connect/route'
import { GET as callback } from '@/app/api/integrations/dzbuild/callback/route'
import { DELETE as disconnect } from '@/app/api/integrations/dzbuild/[connectionId]/route'
import { decrypt } from '@/lib/crypto/encryption'
import { OAUTH_COOKIE } from '@/lib/dzbuild/oauth'

const CLIENT_SECRET = 'client-secret-SENSIBLE'
const CODE          = 'code-SENSIBLE'
const TOKEN_1       = 'token-1-SENSIBLE'
const TOKEN_2       = 'token-2-SENSIBLE'
const REDIRECT_URI  = 'https://app.example.com/api/integrations/dzbuild/callback'
const fetchMock     = vi.fn()

const store = (n: number, token: string) => ({ store_id: `s${n}`, store_name: `Boutique ${n}`, install_id: `i${n}`, access_token: token })
const respond = (body: unknown, status = 200) => fetchMock.mockResolvedValue(Response.json(body, { status }))
const signIn = (userId: string | null) => mockSession.mockResolvedValue(userId ? { user: { id: userId, role: 'VENDOR' } } : null)
const outcome = (res: Response) => new URL(res.headers.get('location')!, 'https://app.example.com').searchParams.get('dzbuild')
const existing = (row: Partial<Row>): Row => ({
  id: 'c_s1', vendorId: 'vB', storeId: 's1', storeName: 'Boutique 1', installId: 'old', accessToken: 'chiffré-B',
  scopes: ['orders:read'], status: 'ACTIVE', disconnectedAt: null, ...row,
})

async function start() {
  const res = await connect()
  const url = new URL(res.headers.get('location')!)
  return { res, url, state: url.searchParams.get('state')!, cookie: res.cookies.get(OAUTH_COOKIE)?.value ?? '' }
}

async function finish(params: Record<string, string>, cookie?: string) {
  const res = await callback(new NextRequest(`${REDIRECT_URI}?${new URLSearchParams(params)}`, {
    headers: cookie ? { cookie: `${OAUTH_COOKIE}=${cookie}` } : {},
  }))
  // Vrai pour chaque retour, quel que soit le résultat.
  const cleared = res.cookies.get(OAUTH_COOKIE)
  expect(cleared).toMatchObject({ value: '', maxAge: 0, path: '/api/integrations/dzbuild' })
  expect(res.headers.get('location')).not.toContain('SENSIBLE')
  return res
}

async function run() {
  const { state, cookie } = await start()
  return finish({ code: CODE, state }, cookie)
}

beforeEach(() => {
  vi.clearAllMocks()
  db.length = 0
  Object.assign(vendors, {
    uA: { id: 'vA', status: 'APPROVED', rejectionReason: null },
    uB: { id: 'vB', status: 'APPROVED', rejectionReason: null },
  })
  Object.assign(mockEnv, {
    INTEGRATION_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    DZBUILD_CLIENT_ID: 'client-id', DZBUILD_CLIENT_SECRET: CLIENT_SECRET, DZBUILD_REDIRECT_URI: REDIRECT_URI,
  })
  mockRateLimit.mockResolvedValue(true)
  signIn('uA')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})

afterEach(() => {
  const logged = JSON.stringify(Object.values(mockLog).flatMap((f) => f.mock.calls))
  expect(logged).not.toContain('SENSIBLE')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('connect', () => {
  it('redirige vers DZBuild avec PKCE et un cookie protégé', async () => {
    respond({ stores: [store(1, TOKEN_1)] })
    const { res, url, state, cookie } = await start()
    expect(url.origin + url.pathname).toBe('https://dzbuild.com/oauth/apps/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code', client_id: 'client-id', redirect_uri: REDIRECT_URI, scope: 'store:read store:write',
      state, code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), code_challenge_method: 'S256',
    })
    expect(res.cookies.get(OAUTH_COOKIE)).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600 })
    expect(cookie).not.toContain(state)

    // Espace encodé en %20, comme le demande DZBuild.
    expect(url.search).toContain('scope=store%3Aread%20store%3Awrite')

    // Le verifier envoyé à l'échange correspond au challenge.
    await finish({ code: CODE, state }, cookie)
    const verifier = new URLSearchParams(fetchMock.mock.calls[0][1].body).get('code_verifier')!
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
  })

  it('sans session : page de connexion ; compte en attente : tableau de bord', async () => {
    signIn(null)
    expect((await connect()).headers.get('location')).toMatch(/^\/auth\/login/)
    signIn('uA')
    vendors.uA.status = 'PENDING'
    const res = await connect()
    expect(res.headers.get('location')).toBe('/dashboard')
    expect(res.cookies.get(OAUTH_COOKIE)).toBeUndefined()
  })

  it.each(['DZBUILD_CLIENT_ID', 'DZBUILD_CLIENT_SECRET', 'DZBUILD_REDIRECT_URI', 'INTEGRATION_ENCRYPTION_KEY'])(
    'variable manquante (%s) : indisponible, sans erreur', async (name) => {
      mockEnv[name] = undefined
      expect(outcome(await connect())).toBe('unavailable')
      expect(outcome(await finish({ code: CODE, state: 'x' }))).toBe('unavailable')
      expect(fetchMock).not.toHaveBeenCalled()
    })

  it('trop de tentatives : refusé', async () => {
    mockRateLimit.mockResolvedValue(false)
    expect(outcome(await connect())).toBe('rate_limited')
  })
})

describe('callback : vérifications avant échange', () => {
  afterEach(() => {
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db).toHaveLength(0)
  })

  it('state invalide, absent, ou cookie absent ou altéré', async () => {
    const { state, cookie } = await start()
    expect(outcome(await finish({ code: CODE, state: 'autre' }, cookie))).toBe('invalid_state')
    expect(outcome(await finish({ code: CODE }, cookie))).toBe('invalid_state')
    expect(outcome(await finish({ code: CODE, state }))).toBe('invalid_state')
    expect(outcome(await finish({ code: CODE, state }, 'v1:a:b:c'))).toBe('invalid_state')
  })

  it('tentative de plus de 10 minutes, même si le cookie est encore envoyé', async () => {
    const { state, cookie } = await start()
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000 + 1, toFake: ['Date'] })
    expect(outcome(await finish({ code: CODE, state }, cookie))).toBe('invalid_state')
  })

  it('mauvais marchand : un autre compte termine la connexion', async () => {
    const { state, cookie } = await start()
    signIn('uB')
    expect(outcome(await finish({ code: CODE, state }, cookie))).toBe('wrong_vendor')
  })

  it('session perdue', async () => {
    const { state, cookie } = await start()
    signIn(null)
    expect((await finish({ code: CODE, state }, cookie)).headers.get('location')).toMatch(/^\/auth\/login/)
  })

  it('refus du marchand', async () => {
    const { state, cookie } = await start()
    expect(outcome(await finish({ error: 'access_denied', state }, cookie))).toBe('denied')
  })
})

describe('callback : échange du code', () => {
  it('envoie le formulaire attendu, une seule fois, avec User-Agent et délai', async () => {
    respond({ stores: [store(1, TOKEN_1)] })
    expect(outcome(await run())).toBe('connected')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://dzbuild.com/oauth/apps/token')
    expect(init.method).toBe('POST')
    expect(init.headers['User-Agent']).toBeTruthy()
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({
      grant_type: 'authorization_code', code: CODE, redirect_uri: REDIRECT_URI,
      code_verifier: expect.any(String), client_id: 'client-id', client_secret: CLIENT_SECRET,
    })
  })

  it.each([
    ['code expiré', { error: 'invalid_grant' }, 400, 'expired_code'],
    ['client refusé', { error: 'invalid_client' }, 401, 'failed'],
    ['panne DZBuild', {}, 503, 'unreachable'],
    ['réponse inattendue', { stores: [{ store_id: 's1' }] }, 200, 'failed'],
    ['aucune boutique', { stores: [] }, 200, 'no_store'],
  ])('%s', async (_label, body, status, expected) => {
    respond(body, status)
    expect(outcome(await run())).toBe(expected)
    expect(db).toHaveLength(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('délai dépassé : aucun nouvel essai', async () => {
    fetchMock.mockRejectedValue(new DOMException(`délai ${CODE}`, 'TimeoutError'))
    expect(outcome(await run())).toBe('unreachable')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('callback : enregistrement', () => {
  it('plusieurs boutiques : chacune avec son token, chiffré', async () => {
    respond({ stores: [store(1, TOKEN_1), store(2, TOKEN_2)] })
    expect(outcome(await run())).toBe('connected')
    expect(JSON.stringify(db)).not.toContain('SENSIBLE')
    expect(db.map((r) => [r.vendorId, r.storeId, r.storeName, r.installId, r.scopes])).toEqual([
      ['vA', 's1', 'Boutique 1', 'i1', ['store:read', 'store:write']],
      ['vA', 's2', 'Boutique 2', 'i2', ['store:read', 'store:write']],
    ])
    expect(decrypt(db[0].accessToken!, 'dzbuild:vA:s1')).toBe(TOKEN_1)
    expect(decrypt(db[1].accessToken!, 'dzbuild:vA:s2')).toBe(TOKEN_2)
    expect(() => decrypt(db[0].accessToken!, 'dzbuild:vB:s1')).toThrow()
  })

  it('boutique déjà liée au même marchand : token remplacé', async () => {
    db.push(existing({ vendorId: 'vA' }))
    respond({ stores: [store(1, TOKEN_2)] })
    expect(outcome(await run())).toBe('connected')
    expect(db).toHaveLength(1)
    expect(decrypt(db[0].accessToken!, 'dzbuild:vA:s1')).toBe(TOKEN_2)
  })

  it('boutique liée activement à un autre marchand : refusée, ligne intacte', async () => {
    db.push(existing({}))
    respond({ stores: [store(1, TOKEN_1)] })
    expect(outcome(await run())).toBe('already_linked')
    expect(db).toEqual([existing({})])
  })

  it('une boutique liée ailleurs et une libre : la libre est enregistrée', async () => {
    db.push(existing({}))
    respond({ stores: [store(1, TOKEN_1), store(2, TOKEN_2)] })
    expect(outcome(await run())).toBe('partial')
    expect(db[0]).toEqual(existing({}))
    expect(db[1]).toMatchObject({ storeId: 's2', vendorId: 'vA' })
  })

  it('boutique déconnectée par un autre marchand : reliée à celui-ci', async () => {
    db.push(existing({ status: 'DISCONNECTED', accessToken: null, disconnectedAt: new Date() }))
    respond({ stores: [store(1, TOKEN_1)] })
    expect(outcome(await run())).toBe('connected')
    expect(db[0]).toMatchObject({ vendorId: 'vA', status: 'ACTIVE', disconnectedAt: null })
  })

  it('scopes réellement accordés enregistrés', async () => {
    respond({ scope: 'store:read', stores: [store(1, TOKEN_1)] })
    await run()
    expect(db[0].scopes).toEqual(['store:read'])
  })

  it('reconnexion : token refusé effacé, lien du menu conservé ; autre marchand : lien oublié', async () => {
    const before = { tokenRejectedAt: new Date(), menuLinkUrl: 'https://x.dz/r/b', menuLinkAddedAt: new Date() }
    db.push(existing({ vendorId: 'vA', ...before }))
    respond({ stores: [store(1, TOKEN_1)] })
    await run()
    expect(db[0]).toMatchObject({ tokenRejectedAt: null, menuLinkUrl: 'https://x.dz/r/b' })

    Object.assign(db[0], { vendorId: 'vB', status: 'DISCONNECTED' })
    respond({ stores: [store(1, TOKEN_1)] })
    await run()
    expect(db[0]).toMatchObject({ vendorId: 'vA', menuLinkUrl: null, menuLinkAddedAt: null })
  })

  it('échec d’enregistrement d’une boutique : les autres sont gardées', async () => {
    prisma.dzbuildConnection.create.mockRejectedValueOnce(new Error('base'))
    respond({ stores: [store(1, TOKEN_1), store(2, TOKEN_2)] })
    expect(outcome(await run())).toBe('partial_error')
    expect(db.map((r) => r.storeId)).toEqual(['s2'])
  })
})

describe('déconnexion', () => {
  const del = (id: string) =>
    disconnect(new Request('https://app.example.com/x', { method: 'DELETE' }), { params: Promise.resolve({ connectionId: id }) })

  it('efface le token et passe à déconnectée', async () => {
    db.push(existing({ vendorId: 'vA' }))
    const res = await del('c_s1')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, menuLinkLeft: false })
    expect(db[0]).toMatchObject({ accessToken: null, status: 'DISCONNECTED', disconnectedAt: expect.any(Date) })
  })

  it('boutique d’un autre marchand : 404, ligne intacte', async () => {
    db.push(existing({}))
    expect((await del('c_s1')).status).toBe(404)
    expect(db).toEqual([existing({})])
  })

  it('sans session : 401 ; compte bloqué : 403', async () => {
    db.push(existing({ vendorId: 'vA' }))
    signIn(null)
    expect((await del('c_s1')).status).toBe(401)
    signIn('uA')
    vendors.uA.status = 'PENDING'
    expect((await del('c_s1')).status).toBe(403)
    expect(db[0].status).toBe('ACTIVE')
  })
})
