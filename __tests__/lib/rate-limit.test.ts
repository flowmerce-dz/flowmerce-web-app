// Ici, la base est simulée : ces tests ne comptent rien. Après tout changement de
// la requête, lancer aussi __tests__/integration/rate-limit.db.test.ts, qui
// compte sur une vraie base (ignoré sans PARTNERS_TEST_DATABASE_URL).
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ queryRaw: vi.fn(), transaction: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: h.queryRaw, $transaction: h.transaction } }))

import { checkRateLimit } from '@/lib/rate-limit'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('checkRateLimit', () => {
  it('autorise quand la requête compte la tentative', async () => {
    h.queryRaw.mockResolvedValue([{ count: 1 }])

    expect(await checkRateLimit('test-key')).toBe(true)
  })

  it('refuse quand la requête ne touche aucune ligne (limite atteinte)', async () => {
    h.queryRaw.mockResolvedValue([])

    expect(await checkRateLimit('test-key', 3)).toBe(false)
  })

  it('retourne false en cas d’erreur', async () => {
    h.queryRaw.mockRejectedValue(new Error('DB error'))

    expect(await checkRateLimit('test-key')).toBe(false)
  })

  it('une seule requête, sans transaction ; clé et limite en paramètres, jamais dans le texte SQL', async () => {
    h.queryRaw.mockResolvedValue([{ count: 1 }])
    await checkRateLimit(`contact:'; DROP TABLE "User"; --`, 7, 60_000)

    const [sql, ...params] = h.queryRaw.mock.calls[0]

    expect(h.queryRaw).toHaveBeenCalledTimes(1)
    expect(h.transaction).not.toHaveBeenCalled()
    expect(sql.join('?')).not.toContain('DROP TABLE')
    expect(params).toEqual(expect.arrayContaining([`contact:'; DROP TABLE "User"; --`, 7]))
  })

  it('la requête ne compte que si la fenêtre est finie ou si la limite n’est pas atteinte', async () => {
    h.queryRaw.mockResolvedValue([{ count: 1 }])
    await checkRateLimit('test-key', 7, 60_000)

    const [sql, ...params] = h.queryRaw.mock.calls[0]

    // Sans cette condition, la requête accepterait tout.
    expect(sql.join('?').replace(/\s+/g, ' ')).toMatch(
      /WHERE current\."resetAt" < \?::timestamptz AT TIME ZONE 'UTC' OR current\."count" < \? RETURNING "count"$/,
    )
    expect(params.at(-1)).toBe(7)
  })
})
