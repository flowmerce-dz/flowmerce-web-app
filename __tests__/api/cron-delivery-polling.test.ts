import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  poll:       vi.fn(),
  completed:  vi.fn(),
  failed:     vi.fn(),
  created:    vi.fn(),
  reconcile:  vi.fn(),
  safeEqual:  vi.fn(),
  purge:      vi.fn(),
  purgeTable: vi.fn(),
  log:        { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  afterQueue: [] as (() => unknown)[],
}))

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (fn: () => unknown) => { h.afterQueue.push(fn) },
}))
vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: 'c'.repeat(32) } }))
vi.mock('@/lib/logger', () => ({ log: h.log }))
vi.mock('@/lib/services/refusal-purge', () => ({ purgeExpiredRefusals: h.purge }))
// Vrai nettoyage des données expirées, sur une base simulée.
vi.mock('@/lib/prisma', () => ({
  prisma: Object.fromEntries(['returnSession', 'customerAccessCode', 'customerSession', 'returnRateLimit']
    .map((table) => [table, { deleteMany: () => h.purgeTable(table) }])),
}))
vi.mock('@/lib/delivery/parcel-polling', () => ({ pollAllParcels: h.poll }))
vi.mock('@/lib/delivery/operations', () => ({ reconcileUncertainOperations: h.reconcile }))
vi.mock('@/lib/services/logistics-notification', () => ({
  notifyOperationCompleted: h.completed,
  notifyOperationFailed:    h.failed,
  notifyOperationCreated:   h.created,
}))
// Espion sur la comparaison, avec l'implémentation réelle.
vi.mock('@/lib/telegram/crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/telegram/crypto')>()
  h.safeEqual.mockImplementation(real.safeEqual)
  return { ...real, safeEqual: h.safeEqual }
})

import { GET } from '@/app/api/cron/delivery-polling/route'

const req = (auth?: string) =>
  new NextRequest('https://app.flowmerce.dz/api/cron/delivery-polling', { headers: auth ? { authorization: auth } : {} })

beforeEach(() => {
  vi.clearAllMocks()
  h.afterQueue.length = 0
  h.purge.mockResolvedValue(2)
  h.purgeTable.mockResolvedValue({ count: 5 })
  h.reconcile.mockResolvedValue({ checked: 2, attached: ['op9'], failed: 1 })
  h.poll.mockResolvedValue({
    polled: 3, newEvents: 4, returnParcelsFound: 1, errors: 1,
    transitions: [
      { operationId: 'op1', type: 'EXCHANGE', from: 'IN_PROGRESS', to: 'COMPLETED' },
      { operationId: 'op2', type: 'REPAIR_RESEND', from: 'IN_PROGRESS', to: 'FAILED' },
      { operationId: 'op3', type: 'EXCHANGE', from: 'CREATED', to: 'IN_PROGRESS' },
    ],
  })
})

describe('GET /api/cron/delivery-polling', () => {
  it('sans CRON_SECRET valable : 401, aucun appel au transporteur', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(`Bearer ${'x'.repeat(32)}`))).status).toBe(401)
    expect((await GET(req(`bearer ${'c'.repeat(32)}`))).status).toBe(401)
    expect((await GET(req(`Bearer ${'c'.repeat(31)}`))).status).toBe(401)
    expect(h.poll).not.toHaveBeenCalled()
    expect(h.reconcile).not.toHaveBeenCalled()
    expect(h.purge).not.toHaveBeenCalled()
    expect(h.purgeTable).not.toHaveBeenCalled()
  })

  it('secret comparé en temps constant (safeEqual), jamais par ===', async () => {
    await GET(req(`Bearer ${'x'.repeat(32)}`))
    expect(h.safeEqual).toHaveBeenCalledWith(`Bearer ${'x'.repeat(32)}`, `Bearer ${'c'.repeat(32)}`)
    h.safeEqual.mockClear()
    await GET(req())
    expect(h.safeEqual).toHaveBeenCalledWith('', `Bearer ${'c'.repeat(32)}`)
  })

  it('appel de Vercel Cron : colis rafraîchis, bilan renvoyé, notifications après la réponse', async () => {
    const res = await GET(req(`Bearer ${'c'.repeat(32)}`))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      polled: 3, newEvents: 4, returnParcelsFound: 1, errors: 1, transitions: 3, expiredRefusals: 2,
      expiredData: { returnSessions: 5, accessCodes: 5, customerSessions: 5, rateLimits: 5 },
      uncertain: { checked: 2, attached: 1, failed: 1 },
    })
    expect(h.completed).not.toHaveBeenCalled()
    expect(h.created).not.toHaveBeenCalled()
    await Promise.all(h.afterQueue.map((fn) => fn()))
    // Opération incertaine retrouvée chez le transporteur : client notifié de sa création.
    expect(h.created).toHaveBeenCalledWith('op9')
    expect(h.created).toHaveBeenCalledTimes(1)
    expect(h.completed).toHaveBeenCalledWith('op1', 'EXCHANGE')
    expect(h.failed).toHaveBeenCalledWith('op2')
    expect(h.completed).toHaveBeenCalledTimes(1)
  })

  it('suppression des refus expirés en échec : les colis sont suivis, l’erreur est journalisée sans donnée personnelle', async () => {
    h.purge.mockRejectedValue(new TypeError('client@example.com 0555112233'))
    const res = await GET(req(`Bearer ${'c'.repeat(32)}`))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ polled: 3, transitions: 3, expiredRefusals: null })
    expect(h.reconcile).toHaveBeenCalledTimes(1)
    expect(h.poll).toHaveBeenCalledTimes(1)
    expect(h.log.error.mock.calls).toEqual([['refusals.purge_error', { err: 'TypeError' }]])
  })

  it('nettoyage des données expirées en échec : les autres tables et les colis sont traités', async () => {
    h.purgeTable.mockImplementation(async (table: string) => {
      if (table === 'returnSession') throw new TypeError('client@example.com CMD-1')
      return { count: 1 }
    })
    const res = await GET(req(`Bearer ${'c'.repeat(32)}`))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      polled: 3, expiredData: { returnSessions: null, accessCodes: 1, customerSessions: 1, rateLimits: 1 },
    })
    expect(h.poll).toHaveBeenCalledTimes(1)
    expect(h.log.error.mock.calls).toEqual([['expired_data.purge_error', { table: 'returnSessions', err: 'TypeError' }]])
  })

  it('erreur inattendue : 500 sans détail', async () => {
    h.poll.mockRejectedValue(new Error('db down'))
    const res = await GET(req(`Bearer ${'c'.repeat(32)}`))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal error' })
  })
})
