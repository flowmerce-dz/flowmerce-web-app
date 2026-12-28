import { describe, it, expect, vi, beforeEach } from 'vitest'

const { create, logError } = vi.hoisted(() => ({ create: vi.fn(), logError: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { partnerAuditEvent: { create } } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: logError } }))

import { recordAudit } from '@/lib/partners/audit'

beforeEach(() => { create.mockReset(); logError.mockReset() })

describe('recordAudit', () => {
  it('transmet les champs et filtre les métadonnées sensibles', async () => {
    create.mockResolvedValue({})
    await recordAudit({
      action: 'AUTHORIZED', actorType: 'VENDOR', actorId: 'v1', partnerAppId: 'p1',
      vendorId: 'v1', linkId: 'l1', ip: '1.1.1.1',
      metadata: { secret: 'x', accessKey: 'y', clientId: 'fmc_1', foo: 1, Code: 'z' },
    })
    expect(create).toHaveBeenCalledWith({ data: {
      action: 'AUTHORIZED', actorType: 'VENDOR', actorId: 'v1', partnerAppId: 'p1',
      vendorId: 'v1', linkId: 'l1', ip: '1.1.1.1',
      metadata: { clientId: 'fmc_1', foo: 1 },
    } })
  })
  it('ne propage pas les erreurs', async () => {
    create.mockRejectedValue(new Error('boom'))
    await expect(recordAudit({ action: 'DENIED', actorType: 'SYSTEM' })).resolves.toBeUndefined()
    expect(logError).toHaveBeenCalledWith('partners.audit_error', expect.anything())
  })
})
