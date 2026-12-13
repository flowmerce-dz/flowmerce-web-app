import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  partnerFind: vi.fn(),
  keyFind: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  logInfo: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerApp: { findUnique: h.partnerFind },
    apiKey: { findUnique: h.keyFind },
  },
}))
vi.mock('@/lib/logger', () => ({
  log: { error: h.logError, warn: h.logWarn, info: h.logInfo },
}))

import { authenticatePartner, validatePartnerKey } from '@/lib/partners/auth'
import { hashToken } from '@/lib/partners/crypto'

const SECRET = 'fms_super-secret-value'
const basic = (id: string, secret: string) =>
  'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64')
const req = (headers: Record<string, string> = {}) =>
  new Request('http://x/api', { headers })

const partner = (over: Record<string, unknown> = {}) => ({
  id: 'p1', clientId: 'fmc_abc', secretHash: hashToken(SECRET), status: 'APPROVED', ...over,
})

async function body(res: Response) {
  return { status: res.status, json: await res.json(), res }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('authenticatePartner', () => {
  it('accepte un secret correct', async () => {
    h.partnerFind.mockResolvedValue(partner())
    const r = await authenticatePartner(req({ authorization: basic('fmc_abc', SECRET) }))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.partner.id).toBe('p1')
    expect(h.partnerFind).toHaveBeenCalledWith({ where: { clientId: 'fmc_abc' } })
  })

  it('renvoie le même 401 pour en-tête absent, mal formé, client inconnu et secret faux', async () => {
    const out: Array<Awaited<ReturnType<typeof body>>> = []
    for (const headers of [{}, { authorization: 'Basic !!!' }] as Record<string, string>[]) {
      const r = await authenticatePartner(req(headers))
      expect(r.ok).toBe(false)
      if (!r.ok) out.push(await body(r.response))
    }
    h.partnerFind.mockResolvedValueOnce(null)
    const unknown = await authenticatePartner(req({ authorization: basic('fmc_zzz', SECRET) }))
    if (!unknown.ok) out.push(await body(unknown.response))
    h.partnerFind.mockResolvedValueOnce(partner())
    const wrong = await authenticatePartner(req({ authorization: basic('fmc_abc', 'nope') }))
    if (!wrong.ok) out.push(await body(wrong.response))

    expect(out).toHaveLength(4)
    for (const o of out) {
      expect(o.status).toBe(401)
      expect(o.json).toEqual(out[0].json)
      expect(o.json.code).toBe('invalid_client')
      expect(o.res.headers.get('Cache-Control')).toBe('no-store')
    }
  })

  it.each(['PENDING', 'SUSPENDED'])('403 partner_not_approved si %s', async (status) => {
    h.partnerFind.mockResolvedValue(partner({ status }))
    const r = await authenticatePartner(req({ authorization: basic('fmc_abc', SECRET) }))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      const o = await body(r.response)
      expect(o.status).toBe(403)
      expect(o.json.code).toBe('partner_not_approved')
    }
  })

  it('503 avec Retry-After si la base échoue, sans fuite du secret dans les logs', async () => {
    h.partnerFind.mockRejectedValue(new Error('db down'))
    const r = await authenticatePartner(req({ authorization: basic('fmc_abc', SECRET) }))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      const o = await body(r.response)
      expect(o.status).toBe(503)
      expect(o.json.code).toBe('service_unavailable')
      expect(o.res.headers.get('Retry-After')).toBe('30')
    }
    expect(h.logError).toHaveBeenCalled()
    expect(JSON.stringify(h.logError.mock.calls)).not.toContain(SECRET)
  })

  it('ne journalise jamais le secret brut', async () => {
    h.partnerFind.mockResolvedValue(partner())
    await authenticatePartner(req({ authorization: basic('fmc_abc', 'wrong-' + SECRET) }))
    const all = JSON.stringify([
      h.logError.mock.calls, h.logWarn.mock.calls, h.logInfo.mock.calls,
    ])
    expect(all).not.toContain(SECRET)
  })
})

const RAW = 'fmr_vendor-key'
const record = (over: Record<string, unknown> = {}) => ({
  id: 'k1',
  isActive: true,
  partnerAppId: 'p1',
  partnerApp: partner(),
  partnerLink: { id: 'l1', status: 'ACTIVE', apiKeyId: 'k1' },
  vendor: { id: 'v1', status: 'PENDING', user: { id: 'u1', role: 'VENDOR' } },
  ...over,
})
const keyReq = () => req({ authorization: `Bearer ${RAW}` })

async function fail(r: Awaited<ReturnType<typeof validatePartnerKey>>) {
  expect(r.ok).toBe(false)
  if (r.ok) throw new Error('unreachable')
  return body(r.response)
}

describe('validatePartnerKey', () => {
  it('accepte une clé valide, vendeur non validé inclus', async () => {
    h.keyFind.mockResolvedValue(record())
    const r = await validatePartnerKey(keyReq())
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.apiKey.id).toBe('k1')
      expect(r.link.id).toBe('l1')
      expect(r.partner.id).toBe('p1')
      expect(r.vendor.user.role).toBe('VENDOR')
    }
    expect(h.keyFind).toHaveBeenCalledWith({
      where: { key: hashToken(RAW) },
      include: { partnerApp: true, partnerLink: true, vendor: { include: { user: true } } },
    })
  })

  it('401 invalid_key si la clé est absente', async () => {
    const o = await fail(await validatePartnerKey(req()))
    expect(o.status).toBe(401)
    expect(o.json.code).toBe('invalid_key')
    expect(h.keyFind).not.toHaveBeenCalled()
  })

  it.each([
    ['inconnue', null],
    ['inactive', record({ isActive: false })],
    ['sans partnerAppId', record({ partnerAppId: null, partnerApp: null })],
    ['lien absent', record({ partnerLink: null })],
    ['lien non actif', record({ partnerLink: { id: 'l1', status: 'REVOKED', apiKeyId: 'k1' } })],
    ['lien d\'une autre clé', record({ partnerLink: { id: 'l1', status: 'ACTIVE', apiKeyId: 'k2' } })],
  ])('401 invalid_key : clé %s', async (_n, rec) => {
    h.keyFind.mockResolvedValue(rec)
    const o = await fail(await validatePartnerKey(keyReq()))
    expect(o.status).toBe(401)
    expect(o.json.code).toBe('invalid_key')
    expect(o.res.headers.get('Cache-Control')).toBe('no-store')
  })

  it.each(['PENDING', 'SUSPENDED'])('403 partner_not_approved si partenaire %s', async (status) => {
    h.keyFind.mockResolvedValue(record({ partnerApp: partner({ status }) }))
    const o = await fail(await validatePartnerKey(keyReq()))
    expect(o.status).toBe(403)
    expect(o.json.code).toBe('partner_not_approved')
  })

  it('403 admin_account pour un utilisateur ADMIN', async () => {
    h.keyFind.mockResolvedValue(
      record({ vendor: { id: 'v1', status: 'APPROVED', user: { id: 'u1', role: 'ADMIN' } } }),
    )
    const o = await fail(await validatePartnerKey(keyReq()))
    expect(o.status).toBe(403)
    expect(o.json.code).toBe('admin_account')
  })

  it('503 avec Retry-After si la base échoue, sans fuite de la clé', async () => {
    h.keyFind.mockRejectedValue(new Error('db down'))
    const o = await fail(await validatePartnerKey(keyReq()))
    expect(o.status).toBe(503)
    expect(o.json.code).toBe('service_unavailable')
    expect(o.res.headers.get('Retry-After')).toBe('30')
    expect(JSON.stringify(h.logError.mock.calls)).not.toContain(RAW)
  })
})
