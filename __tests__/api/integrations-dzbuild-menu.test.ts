// Lien de réclamation dans le menu d'une boutique DZBuild : ajout, retrait et
// déconnexion. DZBuild est simulé par un faux serveur qui garde un vrai menu et
// sa version ; la base est en mémoire, le chiffrement est réel.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'

type Row = Record<string, unknown> & { id: string; vendorId: string }

const { mockEnv, mockLog, mockSession, mockRateLimit, mockPortal, db, prisma } = vi.hoisted(() => {
  const db: Row[] = []
  const hit = (where: Record<string, unknown>) => db.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v))
  return {
    db,
    mockEnv: {} as Record<string, unknown>,
    mockLog: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    mockSession: vi.fn(),
    mockRateLimit: vi.fn(),
    mockPortal: vi.fn(),
    prisma: {
      vendor: {
        findUnique: vi.fn(async ({ where }: { where: { userId: string } }) =>
          ({ id: where.userId.replace('u', 'v'), status: 'APPROVED', rejectionReason: null })),
      },
      dzbuildConnection: {
        findFirst:  vi.fn(async ({ where }: { where: Record<string, unknown> }) => { const r = hit(where)[0]; return r ? { ...r } : null }),
        updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
          const rows = hit(where)
          rows.forEach((r) => Object.assign(r, data))
          return { count: rows.length }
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
vi.mock('@/lib/services/public-slug', () => ({ ensureVendorPublicSlug: async () => 'ma-boutique' }))
vi.mock('@/lib/services/public-return', () => ({ findPortalVendor: mockPortal }))

import { DELETE as removeRoute, POST as addRoute } from '@/app/api/integrations/dzbuild/[connectionId]/menu-link/route'
import { DELETE as disconnectRoute } from '@/app/api/integrations/dzbuild/[connectionId]/route'
import { encrypt } from '@/lib/crypto/encryption'

const TOKEN = 'dzpk_live_SENSIBLE'
const LINK  = 'https://www.example.dz/r/ma-boutique'
const OURS  = { type: 'url', label: 'Réclamation · شكوى', ref: null, url: LINK, show_subcategories: false, children: [] }

const home     = { type: 'home', label: '', ref: null, url: null, show_subcategories: false, children: [] }
const products = {
  type: 'category', label: 'Robes', ref: 12, url: null, show_subcategories: true, champ_inconnu: { a: 1 },
  children: [{ type: 'page', label: 'Guide', ref: 3 }],
}
const footer = [{ key: 'quick_links', label: '', links: [{ type: 'contact', label: '' }] }]
type Menu = Record<string, unknown> & { top: Record<string, unknown>[] }
const base = (): Menu => structuredClone({ v: 1, mega: true, top: [home, products], footer })

// ── Faux DZBuild ─────────────────────────────────────────────────────────────

type Answer = Response | 'lost' | 'applied_then_lost'
interface Put { version: string; menus: Menu | null; key: string }
let shop: { automatic: boolean; menus: Menu; version: number }
let puts: Put[]
/** Réponses imposées au prochain GET ou PUT ; sinon, comportement normal. */
let forced: { GET: (() => Answer | null)[]; PUT: (() => Answer | null)[] }

const apiError = (status: number, code: string, message = '') => Response.json({ error: { code, message } }, { status })
const answer = () => Response.json({
  data: { automatic: shop.automatic, version: `v${shop.version}`, menus: shop.menus, max: { top: 12 } },
})
const merchantEdits = (menus: Menu) => { shop = { automatic: false, menus, version: shop.version + 1 } }

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  expect(url).toBe('https://api.dzbuild.app/v1/store/menus')
  const headers = init.headers as Record<string, string>
  expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
  expect(headers['User-Agent']).toBeTruthy()
  expect(init.signal).toBeInstanceOf(AbortSignal)

  const method = init.method as 'GET' | 'PUT'
  const override = forced[method].shift()?.() ?? null
  if (override === 'lost') throw new TypeError(`réseau ${TOKEN}`)
  if (override instanceof Response) return override
  if (method === 'GET') return answer()

  const body = JSON.parse(init.body as string) as Omit<Put, 'key'>
  puts.push({ ...body, key: headers['Idempotency-Key'] })
  if (body.version !== `v${shop.version}`) return apiError(409, 'write_conflict')
  shop = { automatic: body.menus === null, menus: body.menus ?? base(), version: shop.version + 1 }
  if (override === 'applied_then_lost') throw new TypeError('réseau')
  return answer()
})

// ── Aides ────────────────────────────────────────────────────────────────────

const ctx = (id: string) => ({ params: Promise.resolve({ connectionId: id }) })
const req = new Request('https://www.example.dz/x')
const call = async (route: typeof addRoute, id = 'c1') => {
  const res = await route(req, ctx(id))
  const body = await res.json() as { success?: boolean; error?: string; code?: string; menuLinkLeft?: boolean }
  expect(JSON.stringify(body)).not.toContain('SENSIBLE')
  return { status: res.status, ...body }
}
const add = (id?: string) => call(addRoute, id)
const remove = (id?: string) => call(removeRoute, id)
const disconnect = (id?: string) => call(disconnectRoute, id)
const row = () => db[0]

beforeEach(() => {
  vi.clearAllMocks()
  mockEnv.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  mockEnv.NEXT_PUBLIC_BASE_URL = 'https://www.example.dz'
  mockRateLimit.mockResolvedValue(true)
  mockPortal.mockResolvedValue({ status: 'open' })
  mockSession.mockResolvedValue({ user: { id: 'uA', role: 'VENDOR' } })
  vi.stubGlobal('fetch', fetchMock)
  db.length = 0
  db.push({
    id: 'c1', vendorId: 'vA', storeId: 's1', status: 'ACTIVE', scopes: ['store:read', 'store:write'],
    accessToken: encrypt(TOKEN, 'dzbuild:vA:s1'), tokenRejectedAt: null,
    menuLinkUrl: null, menuLinkAddedAt: null, menuWasAutomatic: false, menuFingerprint: null,
  })
  shop = { automatic: false, menus: base(), version: 1 }
  puts = []
  forced = { GET: [], PUT: [] }
})

afterEach(() => {
  expect(JSON.stringify(Object.values(mockLog).flatMap((f) => f.mock.calls))).not.toContain('SENSIBLE')
  vi.unstubAllGlobals()
})

// ── Ajout ────────────────────────────────────────────────────────────────────

describe('ajout', () => {
  it('menu conservé à l’identique, lien en dernier', async () => {
    expect(await add()).toMatchObject({ status: 200, success: true })
    expect(puts).toEqual([{ version: 'v1', menus: { ...base(), top: [home, products, OURS] }, key: expect.any(String) }])
    expect(row()).toMatchObject({ menuLinkUrl: LINK, menuLinkAddedAt: expect.any(Date), menuWasAutomatic: false })
  })

  it.each([
    ['dans top', (m: Menu) => { m.top.unshift({ ...OURS, label: 'Retours' }) }],
    ['dans children', (m: Menu) => { (m.top[1].children as object[]).push({ type: 'url', label: 'Retours', url: `${LINK}/` }) }],
  ])('lien déjà présent %s : succès sans doublon', async (_label, place) => {
    place(shop.menus)
    expect((await add()).status).toBe(200)
    expect(puts).toHaveLength(0)
    expect(row().menuLinkUrl).toBe(LINK)
  })

  it('deuxième ajout : l’état automatique d’origine est gardé', async () => {
    shop.automatic = true
    await add()
    const saved = { ...row() }
    expect((await add()).status).toBe(200)
    expect(puts).toHaveLength(1)
    expect(row()).toEqual(saved)
  })

  it('menu plein : aucun changement', async () => {
    shop.menus.top = Array.from({ length: 12 }, () => home)
    expect(await add()).toMatchObject({ status: 409, code: 'menu_full', error: expect.stringContaining('copiez le lien') })
    expect(puts).toHaveLength(0)
    expect(row().menuLinkUrl).toBeNull()
  })

  it('409 : relit et réessaie une fois, avec une nouvelle clé et le nouveau menu', async () => {
    const edited = { ...base(), top: [products] }
    forced.PUT.push(() => { merchantEdits(edited); return null })
    expect((await add()).status).toBe(200)
    expect(puts.map((p) => p.version)).toEqual(['v1', 'v2'])
    expect(puts[0].key).not.toBe(puts[1].key)
    expect(shop.menus.top).toEqual([products, OURS])
  })

  it('409 deux fois : abandon, état local inchangé', async () => {
    const conflict = () => apiError(409, 'write_conflict')
    forced.PUT.push(conflict, conflict)
    expect(await add()).toMatchObject({ status: 409, code: 'conflict' })
    expect(forced.PUT).toHaveLength(0)
    expect(row().menuLinkUrl).toBeNull()
  })

  it.each([
    ['401', () => apiError(401, 'unauthorized')],
    ['app désinstallée', () => apiError(403, 'app_uninstalled')],
    ['scope manquant', () => apiError(403, 'forbidden', 'Missing scope: store:write')],
  ])('%s : boutique à reconnecter', async (_label, reply) => {
    forced.GET.push(reply)
    expect(await add()).toMatchObject({ status: 409, code: 'reconnect' })
    expect(row()).toMatchObject({ tokenRejectedAt: expect.any(Date), menuLinkUrl: null, status: 'ACTIVE' })
  })

  it.each([
    [403, 'forbidden'], [429, 'rate_limited'], [500, 'unavailable'], [422, 'rejected'],
  ])('erreur %i : message clair, état local inchangé', async (status, code) => {
    const before = { ...row() }
    forced.PUT.push(() => apiError(status, 'x'))
    expect(await add()).toMatchObject({ code, error: expect.any(String) })
    expect(row()).toEqual(before)
  })

  it('PUT sans réponse mais appliqué : relu, enregistré comme ajouté', async () => {
    shop.automatic = true
    forced.PUT.push(() => 'applied_then_lost')
    expect((await add()).status).toBe(200)
    expect(puts).toHaveLength(1)
    expect(row()).toMatchObject({ menuLinkUrl: LINK, menuWasAutomatic: true })
  })

  it('PUT sans réponse et non appliqué : erreur, état local inchangé', async () => {
    forced.PUT.push(() => 'lost')
    expect(await add()).toMatchObject({ status: 502, code: 'unavailable' })
    expect(row().menuLinkUrl).toBeNull()
  })

  it.each([
    ['sans transporteur', () => mockPortal.mockResolvedValue({ status: 'closed' }), 'closed'],
    ['adresse locale', () => { mockEnv.NEXT_PUBLIC_BASE_URL = 'http://localhost:3000' }, 'not_public'],
    ['ancienne connexion', () => { row().scopes = ['orders:read'] }, 'reconnect'],
  ])('%s : refusé sans appeler DZBuild', async (_label, setup, code) => {
    setup()
    expect(await add()).toMatchObject({ status: 409, code })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ── Retrait ──────────────────────────────────────────────────────────────────

describe('retrait', () => {
  it('menu automatique avant et inchangé : redevient automatique', async () => {
    shop.automatic = true
    await add()
    expect((await remove()).status).toBe(200)
    expect(puts[1].menus).toBeNull()
    expect(shop.automatic).toBe(true)
    expect(row()).toMatchObject({ menuLinkUrl: null, menuLinkAddedAt: null, menuWasAutomatic: false, menuFingerprint: null })
  })

  it('menu automatique avant mais modifié depuis : personnalisation gardée', async () => {
    shop.automatic = true
    await add()
    merchantEdits({ ...shop.menus, top: [products, OURS, home] })
    expect((await remove()).status).toBe(200)
    expect(puts[1].menus).toEqual({ ...base(), top: [products, home] })
  })

  it('menu personnalisé avant : jamais rendu automatique', async () => {
    await add()
    await remove()
    expect(puts[1].menus).toEqual(base())
  })

  it('lien déplacé en sous-lien : seul lui est retiré', async () => {
    await add()
    merchantEdits({ ...base(), top: [home, { ...products, children: [...products.children, OURS] }] })
    expect((await remove()).status).toBe(200)
    expect(shop.menus).toEqual(base())
  })

  it('déjà absent : succès sans écriture', async () => {
    await add()
    merchantEdits(base())
    expect((await remove()).status).toBe(200)
    expect(puts).toHaveLength(1)
    expect(row().menuLinkUrl).toBeNull()
  })

  it('adresse publique changée depuis : c’est l’URL enregistrée qui est retirée', async () => {
    await add()
    mockEnv.NEXT_PUBLIC_BASE_URL = 'https://autre.dz'
    expect((await remove()).status).toBe(200)
    expect(shop.menus.top).toEqual([home, products])
  })

  it.each([
    ['seul élément', { ...base(), top: [OURS] }],
    ['sous-liens du marchand dessous', { ...base(), top: [home, { ...OURS, children: [home] }] }],
    ['déplacé dans le pied de page', { ...base(), footer: [{ label: 'Aide', links: [OURS] }] }],
  ])('%s : rien n’est modifié, retrait à la main', async (_label, menus) => {
    await add()
    merchantEdits(menus)
    expect(await remove()).toMatchObject({ status: 409, code: 'manual' })
    expect(puts).toHaveLength(1)
    expect(row().menuLinkUrl).toBe(LINK)
  })

  it('409 puis succès ; 5xx : état local inchangé', async () => {
    await add()
    forced.PUT.push(() => apiError(503, 'server_error'))
    expect((await remove()).code).toBe('unavailable')
    expect(row().menuLinkUrl).toBe(LINK)
    forced.PUT.push(() => apiError(409, 'write_conflict'))
    expect((await remove()).status).toBe(200)
  })
})

// ── Déconnexion et isolation ─────────────────────────────────────────────────

describe('déconnexion', () => {
  it('retire d’abord le lien', async () => {
    await add()
    expect(await disconnect()).toMatchObject({ status: 200, menuLinkLeft: false })
    expect(shop.menus).toEqual(base())
    expect(row()).toMatchObject({ status: 'DISCONNECTED', accessToken: null, menuLinkUrl: null })
  })

  it('retrait impossible : déconnecte quand même et prévient', async () => {
    await add()
    forced.GET.push(() => 'lost')
    expect(await disconnect()).toMatchObject({ status: 200, menuLinkLeft: true })
    expect(row()).toMatchObject({ status: 'DISCONNECTED', accessToken: null, menuLinkUrl: LINK })
  })

  it('aucun lien ajouté : aucun appel à DZBuild', async () => {
    expect(await disconnect()).toMatchObject({ status: 200, menuLinkLeft: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('accès', () => {
  it('boutique d’un autre marchand : 404, rien n’est appelé ni modifié', async () => {
    row().menuLinkUrl = LINK
    const before = { ...row() }
    mockSession.mockResolvedValue({ user: { id: 'uB', role: 'VENDOR' } })
    for (const action of [add, remove, disconnect]) expect((await action()).status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(row()).toEqual(before)
  })

  it('sans session : 401 ; trop de modifications : 429', async () => {
    mockRateLimit.mockResolvedValue(false)
    expect((await add()).status).toBe(429)
    mockSession.mockResolvedValue(null)
    expect((await add()).status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
