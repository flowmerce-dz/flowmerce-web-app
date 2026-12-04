import { describe, it, expect, beforeEach, vi } from 'vitest'

const { mockEnv, mockLog } = vi.hoisted(() => ({
  mockEnv: {} as Record<string, unknown>,
  mockLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/env', () => ({ env: mockEnv }))

vi.mock('@/lib/logger', () => ({ log: mockLog }))

import { getFreeUntil } from '@/lib/partners/free-until'

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of Object.keys(mockEnv)) delete mockEnv[k]
})

describe('getFreeUntil', () => {
  it('renvoie la date ISO configurée', () => {
    mockEnv.FREE_UNTIL = '2027-06-30'
    expect(getFreeUntil()).toBe('2027-06-30')
    expect(mockLog.warn).not.toHaveBeenCalled()
  })

  it('renvoie null sans avertissement quand la variable est absente', () => {
    expect(getFreeUntil()).toBeNull()
    expect(mockLog.warn).not.toHaveBeenCalled()
  })

  it('renvoie null et journalise une valeur au mauvais format', () => {
    mockEnv.FREE_UNTIL = 'demain'
    expect(getFreeUntil()).toBeNull()
    expect(mockLog.warn).toHaveBeenCalledWith('partners.free_until_invalid')
  })

  it('refuse une date inexistante', () => {
    mockEnv.FREE_UNTIL = '2027-02-31'
    expect(getFreeUntil()).toBeNull()
    expect(mockLog.warn).toHaveBeenCalledWith('partners.free_until_invalid')
  })
})
