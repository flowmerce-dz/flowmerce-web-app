// Page d'autorisation d'une plateforme publique : adresse de la boutique montrée au
// vendeur, et retour par la page relais vers cette seule adresse.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Session } from 'next-auth'

const h = vi.hoisted(() => ({
  reqFind:       vi.fn(),
  reqUpdateMany: vi.fn(),
  transaction:   vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerConnectRequest: { findUnique: h.reqFind, updateMany: h.reqUpdateMany },
    user:                  { findUnique: async () => ({ id: 'u1', email: 'a@exemple.com', password: 'x', role: 'VENDOR', vendor: { id: 'v1' } }) },
    partnerLink:           { findFirst: async () => null },
    partnerAuditEvent:     { create: async () => ({}) },
    $transaction:          h.transaction,
  },
}))
vi.mock('@/lib/services/vendor-terms', () => ({ hasAcceptedTerms: async () => true }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => true }))
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))

import { authorizeConnectRequest, denyConnectRequest, getAuthorizeView } from '@/lib/partners/authorization'

const RELAY = 'https://app.test/connect/retour-boutique'
const TOKEN = 'fmr_x'
const STATE = 'état/avec&caractères=spéciaux#'
const SESSION = { user: { id: 'u1', authMethod: 'password', partnerAppId: null } } as unknown as Session

const request = (over: Record<string, unknown> = {}, redirectUris = [RELAY]) => ({
  id: 'req1', partnerAppId: 'p1', email: 'a@exemple.com', name: 'Ahmed', phone: '0555', shopName: 'Caba Store',
  externalVendorId: `boutique.dz/shop~${'x'.repeat(22)}`, redirectUri: redirectUris[0], state: STATE,
  expiresAt: new Date(Date.now() + 300_000), usedAt: null,
  partnerApp: { id: 'p1', name: 'WooCommerce', logoUrl: null, website: null, status: 'APPROVED', redirectUris },
  ...over,
})

/** Contenu du fragment ; échoue si quelque chose part dans la partie envoyée au serveur. */
function fragment(res: { ok: boolean; redirectTo?: string }): Record<string, string> {
  if (!res.ok || !res.redirectTo) throw new Error('attendu une redirection')
  const [address, hash] = res.redirectTo.split('#')
  expect(address).toBe(RELAY)
  return Object.fromEntries(new URLSearchParams(hash))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://app.test')
  h.reqFind.mockResolvedValue(request())
  h.reqUpdateMany.mockResolvedValue({ count: 1 })
  h.transaction.mockResolvedValue({ code: 'fma_code', linkId: 'l1', userId: 'u1', vendorId: 'v1', created: false })
})
afterEach(() => { vi.unstubAllEnvs() })

describe('plateforme publique', () => {
  it('l’adresse de la boutique est donnée à la page', async () => {
    expect(await getAuthorizeView(TOKEN, SESSION)).toMatchObject({ request: { storeAddress: 'https://boutique.dz/shop' } })
  })

  it('« Autoriser » : code, state et destination dans le fragment de la page relais', async () => {
    expect(fragment(await authorizeConnectRequest(TOKEN, SESSION, null))).toEqual({
      code: 'fma_code', state: STATE, boutique: 'https://boutique.dz',
    })
  })

  it('« Refuser » : même page, sans code', async () => {
    expect(fragment(await denyConnectRequest(TOKEN, null))).toEqual({
      error: 'access_denied', state: STATE, boutique: 'https://boutique.dz',
    })
  })

  it('adresse illisible : rien n’est montré, autorisé ni consommé', async () => {
    h.reqFind.mockResolvedValue(request({ externalVendorId: 'boutique-42' }))
    await expect(getAuthorizeView(TOKEN, SESSION)).rejects.toThrow()
    await expect(authorizeConnectRequest(TOKEN, SESSION, null)).rejects.toThrow()
    await expect(denyConnectRequest(TOKEN, null)).rejects.toThrow()
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.reqUpdateMany).not.toHaveBeenCalled()
  })
})

describe('autre plateforme : rien ne change', () => {
  beforeEach(() => { h.reqFind.mockResolvedValue(request({}, ['https://shop.example/cb?lang=fr'])) })

  it('aucune adresse de boutique', async () => {
    const view = await getAuthorizeView(TOKEN, SESSION)
    expect(view.kind).toBe('link-session')
    expect('request' in view && 'storeAddress' in view.request).toBe(false)
  })

  it('retour à sa propre adresse, sans fragment', async () => {
    const params = new URLSearchParams({ lang: 'fr', code: 'fma_code', state: STATE })
    expect(await authorizeConnectRequest(TOKEN, SESSION, null)).toEqual({ ok: true, redirectTo: `https://shop.example/cb?${params}` })
  })
})
