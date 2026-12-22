// Le comptage lui-même est vérifié sur une vraie base :
// __tests__/integration/rate-limit.db.test.ts.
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
})
