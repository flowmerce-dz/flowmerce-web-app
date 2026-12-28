// Quota des refus à la livraison pour une plateforme publique (WooCommerce).
//
// La clé est sur le serveur du marchand, qui peut donc appeler l'API lui-même : moins que
// YouCan et Shopify, assez pour qui traite ses retours une fois par semaine.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const RELAY = 'https://www.flowmerce-dz.com/connect/retour-boutique'
const CALLBACK = 'https://youcan.flowmerce-dz.com/flowmerce/callback'
const DAY_MS = 24 * 60 * 60 * 1000

const mocks = vi.hoisted(() => ({
  prisma: {
    apiKey:        { findUnique: vi.fn() },
    claim:         { findMany: vi.fn() },
    returnSession: { findFirst: vi.fn() },
    refusalReport: { findUnique: vi.fn() },
  },
  checkRateLimit: vi.fn(),
  reportRefusal:  vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mocks.checkRateLimit }))
vi.mock('@/lib/fraud-score', () => ({ reportRefusal: mocks.reportRefusal }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { POST } from '@/app/api/fraud/report-refusal/route'

/** Clé d'une boutique reliée à une plateforme qui a ces adresses enregistrées. */
function keyOfPlatform(redirectUris: string[]) {
  const partnerApp: Record<string, unknown> = { status: 'APPROVED', redirectUris }
  mocks.prisma.apiKey.findUnique.mockImplementation(async ({ include }) => ({
    id: 'k1',
    vendorId: 'v1',
    isActive: true,
    partnerAppId: 'app-1',
    vendor: { status: 'APPROVED', returnPolicy: null },
    // Comme la base : les seules colonnes demandées.
    partnerApp: Object.fromEntries(Object.keys(include.partnerApp.select).map((c) => [c, partnerApp[c]])),
  }))
}

function report() {
  return POST(new NextRequest('https://www.flowmerce-dz.com/api/fraud/report-refusal', {
    method:  'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'flk_x' },
    body:    JSON.stringify({ customer_phone: '0555112233', order_id: 'WC-ABCD-12-0' }),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://www.flowmerce-dz.com')
  mocks.prisma.claim.findMany.mockResolvedValue([])
  mocks.checkRateLimit.mockResolvedValue(true)
  mocks.reportRefusal.mockResolvedValue({
    alreadyReported: false, reportedAt: new Date(), newFraudScore: 10, distinctVendors: 1, totalRefusals: 1,
  })
})

describe('quota des refus à la livraison, selon la plateforme', () => {
  it.each<[string, string[], number]>([
    ['publique (WooCommerce)', [RELAY], 100],
    ['avec son serveur (YouCan, Shopify) : inchangé', [CALLBACK], 200],
    ['page relais ajoutée à une autre adresse : pas publique', [CALLBACK, RELAY], 200],
  ])('%s', async (_label, redirectUris, max) => {
    keyOfPlatform(redirectUris)

    expect((await report()).status).toBe(200)
    expect(mocks.checkRateLimit.mock.calls).toEqual([['refusal:v1:app-1', max, DAY_MS]])
  })

  it('quota atteint : 429, rien n’est signalé', async () => {
    keyOfPlatform([RELAY])
    mocks.checkRateLimit.mockResolvedValue(false)

    expect((await report()).status).toBe(429)
    expect(mocks.reportRefusal).not.toHaveBeenCalled()
  })
})
