import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({
  handle:    vi.fn(),
  completed: vi.fn(),
  failed:    vi.fn(),
  log:       { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// after() exige un contexte de requête Next, absent en test : exécution immédiate.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))
vi.mock('@/lib/delivery/zr-express/webhook-handler', () => ({ handleZrWebhook: h.handle, MAX_WEBHOOK_BODY: 1024 }))
vi.mock('@/lib/services/logistics-notification', () => ({
  notifyOperationCompleted: h.completed,
  notifyOperationFailed:    h.failed,
}))
vi.mock('@/lib/logger', () => ({ log: h.log }))

import { NextRequest } from 'next/server'
import { POST as handler } from '@/app/api/webhooks/zr/[integrationId]/route'

const INT_ID = 'cmintegration000000001'
const req = (body: string) =>
  new NextRequest(`https://app.test/api/webhooks/zr/${INT_ID}`, { method: 'POST', body, headers: { 'svix-id': 'msg_1' } })
const POST = (r: NextRequest, integrationId = INT_ID) =>
  handler(r, { params: Promise.resolve({ integrationId }) })

beforeEach(() => vi.clearAllMocks())

describe('POST /api/webhooks/zr/[integrationId]', () => {
  it('transmet le corps BRUT, octet pour octet, au traitement', async () => {
    h.handle.mockResolvedValue({ status: 200, outcome: 'unknown_parcel' })
    const raw = '{ "eventType" : "parcel.state.updated",\n "data": {"id":"x"} }'
    const res = await POST(req(raw))
    expect(res.status).toBe(200)
    expect(h.handle.mock.calls[0][0].rawBody).toBe(raw)
  })

  it('transmet l’identifiant d’intégration lu dans l’URL, et les en-têtes', async () => {
    h.handle.mockResolvedValue({ status: 200, outcome: 'ignored' })
    await POST(req('{}'), 'cmautreintegration0001')
    const arg = h.handle.mock.calls[0][0]
    expect(arg.integrationId).toBe('cmautreintegration0001')
    expect(arg.headers.get('svix-id')).toBe('msg_1')
  })

  it('signature refusée → 401, rien n’est renvoyé du corps', async () => {
    h.handle.mockResolvedValue({ status: 401, outcome: 'unauthorized' })
    const res = await POST(req('{"secret":"leak"}'))
    expect(res.status).toBe(401)
    expect(await res.text()).not.toContain('leak')
  })

  it('corps trop gros → 413 sans traitement', async () => {
    const res = await POST(req('x'.repeat(2048)))
    expect(res.status).toBe(413)
    expect(h.handle).not.toHaveBeenCalled()
  })

  it('transition COMPLETED → notification client ; FAILED → notification marchand', async () => {
    h.handle.mockResolvedValueOnce({ status: 200, outcome: 'processed', transition: { operationId: 'op1', type: 'EXCHANGE', from: 'IN_PROGRESS', to: 'COMPLETED' } })
    await POST(req('{}'))
    expect(h.completed).toHaveBeenCalledWith('op1', 'EXCHANGE')

    h.handle.mockResolvedValueOnce({ status: 200, outcome: 'processed', transition: { operationId: 'op2', type: 'REPAIR_RESEND', from: 'IN_PROGRESS', to: 'FAILED' } })
    await POST(req('{}'))
    expect(h.failed).toHaveBeenCalledWith('op2')
  })

  it('sans transition (doublon, état inchangé) → aucune notification', async () => {
    h.handle.mockResolvedValue({ status: 200, outcome: 'duplicate' })
    await POST(req('{}'))
    h.handle.mockResolvedValue({ status: 200, outcome: 'processed', transition: { operationId: 'op1', type: 'EXCHANGE', from: 'CREATED', to: 'IN_PROGRESS' } })
    await POST(req('{}'))
    expect(h.completed).not.toHaveBeenCalled()
    expect(h.failed).not.toHaveBeenCalled()
  })

  it('erreur de notre côté → 500 (Svix réessaiera), corps non journalisé', async () => {
    h.handle.mockRejectedValue(new Error('db down'))
    const res = await POST(req('{"customer":"Client Réel"}'))
    expect(res.status).toBe(500)
    expect(JSON.stringify(h.log.error.mock.calls)).not.toContain('Client Réel')
  })
})
