// Accords du client, dossier compté et nettoyage quotidien, sur base PostgreSQL
// RÉELLE et TEMPORAIRE, par les vraies routes.
//
// Mêmes règles que partners.db.test.ts : ignoré sans
// PARTNERS_TEST_DATABASE_URL, et toute autre base que
// `flowmerce_partners_check` est refusée.

import { describe, it, expect, vi, afterAll, beforeAll } from 'vitest'
import { NextRequest } from 'next/server'

const DB_URL = process.env.PARTNERS_TEST_DATABASE_URL

vi.mock('@/lib/prisma', async () => {
  const url = process.env.PARTNERS_TEST_DATABASE_URL
  if (!url) return { prisma: undefined }
  if (new URL(url).pathname !== '/flowmerce_partners_check') {
    throw new Error('PARTNERS_TEST_DATABASE_URL doit viser la base flowmerce_partners_check')
  }
  const { PrismaClient } = await import('@prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { Pool } = await import('pg')
  return { prisma: new PrismaClient({ adapter: new PrismaPg(new Pool({ connectionString: url })) }) }
})
vi.mock('@/lib/logger', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NODE_ENV: 'test', ML_ENABLED: 'false', ML_API_URL: 'https://ml.test', ML_INTERNAL_SECRET: 's' } }))
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { role: 'ADMIN', email: 'admin@flowmerce.test' } }) }))
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: async () => {}, notifyVendorNewClaim: async () => {} }))
vi.mock('@/lib/telegram/notify', () => ({ telegramNotifyVendorNewClaim: async () => {} }))
vi.mock('@/lib/telegram/links', () => ({ createClaimLinkUrl: async () => null }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))
const saveClaimApi = vi.fn<(url: string, init: { body: string }) => Promise<Response>>(async () => Response.json({ message: 'ok' }, { status: 201 }))
vi.stubGlobal('fetch', saveClaimApi)

import { prisma } from '@/lib/prisma'
import { hashApiKey } from '@/lib/utils'
import { purgeExpiredData } from '@/lib/services/expired-data-purge'
import { POST as postReturn } from '@/app/api/v1/returns/route'
import { POST as postExport } from '@/app/api/admin/claims/export/route'

const RUN = `essai-accord-${Date.now().toString(36)}`
const KEY = `flw_${RUN}`
const HOUR = 3_600_000
const DAY = 24 * HOUR
let vendorId = ''

const submit = (orderId: string, consents: Record<string, unknown>) =>
  postReturn(new NextRequest('https://app.test/api/v1/returns', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': KEY },
    body: JSON.stringify({ orderId: `${RUN}-${orderId}`, productId: 'P1', answers: {
      order_id: `${RUN}-${orderId}`, customer_id: `CUST-${RUN}`, customer_name: 'Client', customer_email: `${RUN}@example.test`,
      product_name: 'Sac', reason: 'Produit défectueux', desired_resolution: 'REFUND', ...consents,
    } }),
  }))

describe.skipIf(!DB_URL)('accords et nettoyage sur PostgreSQL', () => {
  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        email: `${RUN}@shop.test`, name: 'Vendeur', role: 'VENDOR',
        vendor: { create: {
          companyName: 'Boutique', phone: '0555000000', status: 'APPROVED',
          apiKeys: { create: { name: 'essai', key: hashApiKey(KEY) } },
        } },
      },
      include: { vendor: true },
    })
    vendorId = user.vendor!.id
  })
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: `${RUN}@shop.test` } })
    await prisma.customerFraudRecord.deleteMany({ where: { customerEmail: `${RUN}@example.test` } })
    await prisma.returnRateLimit.deleteMany({ where: { key: { contains: RUN } } })
    await prisma.$disconnect()
  })

  it('accord 1 seul : acceptée mais jamais exportée ; les deux : exportée ; aucun : refusée', async () => {
    expect((await submit('aucun', {})).status).toBe(400)
    const first = await submit('un', { data_consent: true })
    const both  = await submit('deux', { data_consent: true, data_training_consent: true })
    expect([first.status, both.status]).toEqual([201, 201])
    const [{ claim_id: firstId }, { claim_id: bothId }] = [await first.json(), await both.json()]

    const claims = await prisma.claim.findMany({ where: { vendorId }, orderBy: { createdAt: 'asc' } })
    expect(claims.map((c) => [c.id, c.dataConsentAt !== null, c.dataTrainingConsentAt !== null])).toEqual([
      [firstId, true, false], [bothId, true, true],
    ])

    // Tranchées toutes les deux par un humain : seul l'accord les distingue.
    await prisma.claim.updateMany({ where: { vendorId }, data: { resolutionSource: 'HUMAN', aiDecision: 'Exchange' } })
    await (await postExport()).text()

    const rows = saveClaimApi.mock.calls.map(([, init]) => JSON.parse(init.body))
    expect(rows.map((r) => [r.Order_ID, r.Customer_ID])).toEqual([[bothId, '']])
    expect(JSON.stringify(rows)).not.toContain(RUN)
    const exported = await prisma.claim.findMany({ where: { vendorId, exportedToML: true }, select: { id: true } })
    expect(exported).toEqual([{ id: bothId }])
  })

  it('les deux réclamations portent le dossier client qui les compte ; sa suppression le vide', async () => {
    const record = await prisma.customerFraudRecord.findFirstOrThrow({ where: { customerEmail: `${RUN}@example.test` } })
    expect(record.totalClaims).toBe(2)
    expect(await prisma.claim.count({ where: { vendorId, fraudRecordId: record.id } })).toBe(2)

    await prisma.customerFraudRecord.delete({ where: { id: record.id } })
    expect(await prisma.claim.count({ where: { vendorId, fraudRecordId: null } })).toBe(2)
  })

  it('nettoyage : 30 jours pour les sessions de retour, 24 h pour le reste, et rien au second passage', async () => {
    const now = new Date()
    const at = (ms: number) => new Date(now.getTime() - ms)
    const limits = { session: [30 * DAY + HOUR, 30 * DAY - HOUR], short: [DAY + HOUR, DAY - HOUR] }
    await prisma.returnSession.createMany({ data: limits.session.map((ms, i) => ({
      token: `${RUN}-${i}`, merchantId: vendorId, orderId: 'O', customerEmail: 'c@example.test', productName: 'P', customerName: 'C', expiresAt: at(ms),
    })) })
    await prisma.customerAccessCode.createMany({ data: limits.short.map((ms, i) => ({ contactHash: `${RUN}-${i}`, codeHash: 'x', expiresAt: at(ms) })) })
    await prisma.customerSession.createMany({ data: limits.short.map((ms, i) => ({ tokenHash: `${RUN}-${i}`, contactType: 'email', contact: 'c@example.test', expiresAt: at(ms) })) })
    await prisma.returnRateLimit.createMany({ data: limits.short.map((ms, i) => ({ key: `${RUN}-${i}`, resetAt: at(ms) })) })

    const first = await purgeExpiredData(now)
    for (const count of Object.values(first)) expect(count).toBeGreaterThanOrEqual(1)

    const kept = [`${RUN}-1`]
    expect((await prisma.returnSession.findMany({ where: { token: { startsWith: RUN } } })).map((r) => r.token)).toEqual(kept)
    expect((await prisma.customerAccessCode.findMany({ where: { contactHash: { startsWith: RUN } } })).map((r) => r.contactHash)).toEqual(kept)
    expect((await prisma.customerSession.findMany({ where: { tokenHash: { startsWith: RUN } } })).map((r) => r.tokenHash)).toEqual(kept)
    expect((await prisma.returnRateLimit.findMany({ where: { key: { in: [`${RUN}-0`, `${RUN}-1`] } } })).map((r) => r.key)).toEqual(kept)

    expect(await purgeExpiredData(now)).toEqual({ returnSessions: 0, accessCodes: 0, customerSessions: 0, rateLimits: 0 })
    await prisma.customerAccessCode.deleteMany({ where: { contactHash: { startsWith: RUN } } })
    await prisma.customerSession.deleteMany({ where: { tokenHash: { startsWith: RUN } } })
  })
})
