import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { verifyCredentials } from '@/lib/delivery/zr-express/client'

const SECRET = 'sk_zr_' + 'a'.repeat(40)
const TENANT = '3f1c2b9e-6a4d-4e8f-9b2a-1c3d5e7f9a0b'

function profile(memberships: Array<Record<string, unknown>>) {
  return new Response(
    JSON.stringify({ id: 'u1', firstName: 'A', lastName: 'B', email: 'a@b.dz', memberships }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

const fetchMock = vi.fn()

describe('ZR Express — verifyCredentials', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('appelle GET /api/v1/users/profile avec X-Api-Key, sans X-Tenant ni Bearer', async () => {
    fetchMock.mockResolvedValue(profile([{ tenantId: TENANT, tenantName: 'Ma Boutique', isActive: true }]))
    await verifyCredentials(SECRET, TENANT)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.zrexpress.app/api/v1/users/profile')
    expect(init.method).toBe('GET')
    expect(init.headers['X-Api-Key']).toBe(SECRET)
    expect(init.headers['X-Tenant']).toBeUndefined()
    expect(init.headers.Authorization).toBeUndefined()
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(String(url)).not.toContain(SECRET)
  })

  it('200 + tenant actif → ok avec le nom du compte', async () => {
    fetchMock.mockResolvedValue(profile([
      { tenantId: 'autre', tenantName: 'Autre', isActive: true },
      { tenantId: TENANT, tenantName: 'Ma Boutique', isActive: true, type: 'supplier', roles: ['supplier-admin'] },
    ]))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: true, accountName: 'Ma Boutique' })
  })

  it('compare le tenant sans tenir compte de la casse ni des espaces', async () => {
    fetchMock.mockResolvedValue(profile([{ tenantId: TENANT, tenantName: 'X', isActive: true }]))
    expect(await verifyCredentials(SECRET, `  ${TENANT.toUpperCase()} `)).toMatchObject({ ok: true })
  })

  it('401 → invalid_key', async () => {
    fetchMock.mockResolvedValue(new Response('{"message":"Unauthorized"}', { status: 401 }))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'invalid_key' })
  })

  it('200 mais tenant absent → tenant_mismatch', async () => {
    fetchMock.mockResolvedValue(profile([{ tenantId: 'autre', tenantName: 'Autre', isActive: true }]))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'tenant_mismatch' })
  })

  it('200 mais tenant inactif → tenant_mismatch', async () => {
    fetchMock.mockResolvedValue(profile([{ tenantId: TENANT, tenantName: 'X', isActive: false }]))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'tenant_mismatch' })
  })

  it('erreur réseau → unreachable', async () => {
    fetchMock.mockRejectedValue(new TypeError(`fetch failed ${SECRET}`))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'unreachable' })
  })

  it('délai dépassé → unreachable', async () => {
    fetchMock.mockRejectedValue(new DOMException('timeout', 'TimeoutError'))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'unreachable' })
  })

  it('5xx → unreachable ; 429 → rate_limited', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'unreachable' })
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429 }))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'rate_limited' })
  })

  it('réponse 200 mal formée → unexpected', async () => {
    fetchMock.mockResolvedValue(new Response('{"foo":1}', { status: 200 }))
    expect(await verifyCredentials(SECRET, TENANT)).toEqual({ ok: false, reason: 'unexpected' })
  })
})
