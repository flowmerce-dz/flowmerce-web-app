// Plateforme publique (extension distribuée, sans secret) : identification,
// limites par IP et contrôle de l'adresse de la boutique.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  partnerFind: vi.fn(),
  reqCreate:   vi.fn(),
  auditCreate: vi.fn(),
  rateLimit:   vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerApp:            { findUnique: h.partnerFind },
    partnerConnectRequest: { create: h.reqCreate },
    partnerAuditEvent:     { create: h.auditCreate },
  },
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => h.rateLimit(...a) }))
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import { POST as connectRequests } from '@/app/api/partners/connect-requests/route'
import { POST as token } from '@/app/api/partners/token/route'
import { hashToken } from '@/lib/partners/crypto'

const RELAY = 'https://app.test/connect/retour-boutique'
const OWN = 'https://shop.example/cb'
const SECRET = 'fms_secret'
const STORE_ID = `boutique.dz/shop~${'x'.repeat(22)}`
const basic = (secret: string) => 'Basic ' + Buffer.from(`fmc_woo:${secret}`).toString('base64')

const platform = (over: Record<string, unknown> = {}) => ({
  id: 'p1', clientId: 'fmc_woo', secretHash: hashToken(SECRET), status: 'APPROVED', redirectUris: [RELAY], ...over,
})

const connectBody = (over: Record<string, unknown> = {}) => ({
  email: 'ahmed@exemple.com', name: 'Ahmed Benali', phone: '0555123456', shop_name: 'Caba Store',
  external_vendor_id: STORE_ID, redirect_uri: RELAY, state: 'abcdefgh',
  code_challenge: 'A'.repeat(43), code_challenge_method: 'S256', ...over,
})

function call(
  route: typeof connectRequests,
  { secret = '', body = connectBody(), ip = '203.0.113.9' as string | null } = {},
) {
  const headers: Record<string, string> = { 'content-type': 'application/json', authorization: basic(secret) }
  if (ip) headers['x-forwarded-for'] = ip
  return route(new NextRequest('http://x/api/partners', { method: 'POST', headers, body: JSON.stringify(body) }))
}

const outcome = async (res: Response) => ({ status: res.status, code: (await res.json()).code })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://app.test')
  h.partnerFind.mockResolvedValue(platform())
  h.rateLimit.mockResolvedValue(true)
  h.reqCreate.mockResolvedValue({ id: 'r1' })
  h.auditCreate.mockResolvedValue({})
})
afterEach(() => { vi.unstubAllEnvs() })

describe('identification d’une plateforme publique', () => {
  it('secret vide : la demande est créée, avec l’identifiant de la boutique inchangé', async () => {
    const res = await call(connectRequests)
    expect(res.status).toBe(201)
    expect(h.reqCreate.mock.calls[0][0].data).toMatchObject({ externalVendorId: STORE_ID, redirectUri: RELAY })
  })

  it('secret vide : l’échange du code passe l’identification', async () => {
    expect(await outcome(await call(token, { body: {} as never }))).toEqual({ status: 400, code: 'invalid_request' })
  })

  it.each(['autre', SECRET])('secret « %s » : refusé, elle n’en a pas', async (secret) => {
    expect(await outcome(await call(connectRequests, { secret }))).toEqual({ status: 401, code: 'invalid_client' })
    expect(await outcome(await call(token, { secret }))).toEqual({ status: 401, code: 'invalid_client' })
    expect(h.reqCreate).not.toHaveBeenCalled()
  })

  it('suspendue : refusée', async () => {
    h.partnerFind.mockResolvedValue(platform({ status: 'SUSPENDED' }))
    expect(await outcome(await call(connectRequests))).toEqual({ status: 403, code: 'partner_not_approved' })
  })
})

describe('les autres plateformes gardent leur secret', () => {
  it.each([
    ['sa propre adresse', [OWN]],
    ['la page relais ajoutée par erreur à la sienne', [OWN, RELAY]],
  ])('secret vide refusé avec %s', async (_cas, redirectUris) => {
    h.partnerFind.mockResolvedValue(platform({ redirectUris }))
    expect(await outcome(await call(connectRequests))).toEqual({ status: 401, code: 'invalid_client' })
    expect(await outcome(await call(token))).toEqual({ status: 401, code: 'invalid_client' })
  })

  it('identifiant de boutique libre, limites par plateforme', async () => {
    h.partnerFind.mockResolvedValue(platform({ redirectUris: [OWN] }))
    const body = connectBody({ external_vendor_id: 'boutique 42', redirect_uri: OWN })
    expect((await call(connectRequests, { secret: SECRET, body })).status).toBe(201)
    await call(token, { secret: SECRET, body: {} as never })
    expect(h.rateLimit.mock.calls).toEqual([['partners:connect:p1', 60, 60_000], ['partners:token:p1', 30, 60_000]])
  })
})

describe('adresse de la boutique et limites d’une plateforme publique', () => {
  it.each(['boutique-42', 'boutique.dz', `boutique.dz@pirate.com~${'x'.repeat(22)}`])(
    'identifiant « %s » refusé : l’adresse montrée doit être lisible',
    async (external_vendor_id) => {
      const res = await call(connectRequests, { body: connectBody({ external_vendor_id }) })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ code: 'invalid_request', error: 'Paramètre invalide : external_vendor_id' })
      expect(h.reqCreate).not.toHaveBeenCalled()
    },
  )

  it('une autre adresse de retour que la page relais est refusée', async () => {
    const res = await call(connectRequests, { body: connectBody({ redirect_uri: 'https://boutique.dz/wp-admin/' }) })
    expect(await outcome(res)).toEqual({ status: 400, code: 'invalid_redirect_uri' })
  })

  it('une limite par IP : une personne ne bloque pas les autres boutiques', async () => {
    await call(connectRequests)
    await call(token, { body: {} as never })
    await call(connectRequests, { ip: '198.51.100.7' })
    await call(connectRequests, { ip: null })
    expect(h.rateLimit.mock.calls).toEqual([
      ['partners:connect:p1:203.0.113.9', 60, 60_000],
      ['partners:token:p1:203.0.113.9', 30, 60_000],
      ['partners:connect:p1:198.51.100.7', 60, 60_000],
      ['partners:connect:p1:sans-ip', 60, 60_000],
    ])
  })
})
