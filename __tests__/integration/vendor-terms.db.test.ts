// Acceptation des conditions d'utilisation, sur base PostgreSQL RÉELLE et
// TEMPORAIRE : vraies gardes, vraie action, vraie autorisation partenaire.
//
// Mêmes règles que partners.db.test.ts : ignoré sans
// PARTNERS_TEST_DATABASE_URL, et toute autre base que
// `flowmerce_partners_check` est refusée.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Session } from 'next-auth'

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
  return { prisma: new PrismaClient({ adapter: new PrismaPg(new Pool({ connectionString: url, max: 20 })) }) }
})
const m = vi.hoisted(() => ({ user: null as Record<string, unknown> | null, version: '2027-01-01' }))
async function session() {
  return m.user ? { user: m.user, expires: '2099-01-01' } : null
}
vi.mock('@/lib/getSession', () => ({ getSessionServer: session, getSessionFromRequest: session }))
vi.mock('@/lib/auth', () => ({ auth: session }))
vi.mock('@/lib/terms', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/terms')>()
  return { ...real, get TERMS_VERSION() { return m.version } }
})
vi.mock('@/lib/logger', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/env', () => ({ env: { NODE_ENV: 'test', NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))
vi.mock('@/lib/partners/mail', () => ({ sendPartnerEmail: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => true }))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT:${url}`) },
  useRouter: () => ({}), usePathname: () => '/dashboard',
}))

import { prisma } from '@/lib/prisma'
import { hashApiKey } from '@/lib/utils'
import { generateToken, hashToken, pkceChallengeS256 } from '@/lib/partners/crypto'
import { createConnectRequest } from '@/lib/partners/connect-requests'
import { authorizeConnectRequest, getAuthorizeView } from '@/lib/partners/authorization'
import { checkVendorAccess } from '@/lib/vendorGuard'
import { acceptTermsAction } from '@/app/conditions/accepter/actions'
import DashboardPage from '@/app/dashboard/page'
import { GET as readMe } from '@/app/api/vendors/me/route'
import { POST as reportRefusal } from '@/app/api/fraud/report-refusal/route'

const RUN = `essai-accord-marchand-${Date.now().toString(36)}`
const REDIRECT_URI = 'https://partenaire.test/callback'
const ACCEPT = 'REDIRECT:/conditions/accepter'
let seq = 0
const uid = () => `${RUN}-${seq++}`

async function shop(status: 'APPROVED' | 'PENDING' = 'APPROVED', login: Record<string, unknown> = {}) {
  const key = `flw_${uid()}`
  const user = await prisma.user.create({
    data: {
      email: `${key}@shop.test`, name: 'Vendeur', role: 'VENDOR',
      vendor: { create: { companyName: 'Boutique', phone: '0555000000', status, apiKeys: { create: { name: 'essai', key: hashApiKey(key) } } } },
    },
    include: { vendor: true },
  })
  const vendorId = user.vendor!.id
  m.user = { id: user.id, role: 'VENDOR', email: user.email, vendorId, authMethod: 'password', ...login }
  return { key, userId: user.id, vendorId }
}

const accept = (suite = '/dashboard') => {
  const form = new FormData()
  form.set('terms', m.version)
  form.set('suite', suite)
  return acceptTermsAction({}, form).then(() => null, (e: Error) => e.message)
}
const rows = (vendorId: string) => prisma.vendorTermsAcceptance.findMany({ where: { vendorId }, orderBy: { version: 'asc' } })
const blocked = () => checkVendorAccess().then(() => null, (e: Error) => e.message)

const partner = () => prisma.partnerApp.create({
  data: { name: uid(), clientId: generateToken('fmc'), secretHash: hashToken(generateToken('fms')), redirectUris: [REDIRECT_URI], status: 'APPROVED' },
})
async function connectRequest(app: Awaited<ReturnType<typeof partner>>, email: string) {
  const { requestToken } = await createConnectRequest(app, {
    email, name: 'Vendeur Test', phone: '0555 00 00 00', shop_name: 'Boutique Test', external_vendor_id: uid(),
    redirect_uri: REDIRECT_URI, state: uid(), code_challenge: pkceChallengeS256(generateToken('fms').slice(4)), code_challenge_method: 'S256',
  }, null)
  return requestToken
}
const asSession = (userId: string) => ({ user: { id: userId }, expires: '2099-01-01' }) as unknown as Session

describe.skipIf(!DB_URL)('accord du marchand sur PostgreSQL', () => {
  beforeEach(() => {
    m.user = null
    m.version = '2027-01-01'
  })
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { contains: RUN } } })
    await prisma.partnerApp.deleteMany({ where: { name: { startsWith: RUN } } })
    await prisma.$disconnect()
  })

  it('compte existant : bloqué, accepte, entre ; date et version gardées', async () => {
    const { vendorId } = await shop()
    expect(await blocked()).toBe(ACCEPT)
    await expect(DashboardPage()).rejects.toThrow(ACCEPT)
    expect((await readMe()).status).toBe(403)

    expect(await accept('/dashboard/claims')).toBe('REDIRECT:/dashboard/claims')

    expect(await blocked()).toBeNull()
    expect((await readMe()).status).toBe(200)
    const [row] = await rows(vendorId)
    expect(row).toMatchObject({ vendorId, version: '2027-01-01' })
    expect(Math.abs(Date.now() - row.acceptedAt.getTime())).toBeLessThan(60_000)
  })

  it('dix envois en même temps, puis un autre : une seule ligne, première date gardée', async () => {
    const { vendorId } = await shop()
    expect(new Set(await Promise.all(Array.from({ length: 10 }, () => accept())))).toEqual(new Set(['REDIRECT:/dashboard']))
    const [first, ...others] = await rows(vendorId)
    expect(others).toEqual([])
    await accept()
    expect(await rows(vendorId)).toEqual([first])
  })

  it('nouvelle version : accord redemandé, ancienne ligne gardée telle quelle', async () => {
    const { vendorId } = await shop()
    await accept()
    const [old] = await rows(vendorId)

    m.version = '2027-06-01'
    expect(await blocked()).toBe(ACCEPT)
    await accept()
    expect(await blocked()).toBeNull()
    const after = await rows(vendorId)
    expect(after.map((r) => r.version)).toEqual(['2027-01-01', '2027-06-01'])
    expect(after[0]).toEqual(old)
  })

  it('compte en attente (après une invitation) : l’écran d’accord, puis l’attente de validation', async () => {
    await shop('PENDING')
    await expect(DashboardPage()).rejects.toThrow(ACCEPT)
    expect(await accept()).toBe('REDIRECT:/dashboard')
    await expect(DashboardPage()).resolves.toBeTruthy()
    expect(await blocked()).toBe('REDIRECT:/dashboard')
  })

  it('entrée depuis une application : même écran', async () => {
    const app = await partner()
    const { vendorId } = await shop()
    const link = await prisma.partnerLink.create({ data: { partnerAppId: app.id, vendorId, externalVendorId: uid(), status: 'ACTIVE', lastAuthorizedAt: new Date() } })
    Object.assign(m.user!, { authMethod: 'partner', partnerAppId: app.id, partnerLinkId: link.id })
    expect(await blocked()).toBe(ACCEPT)
    expect(await accept()).toBe('REDIRECT:/dashboard')
    expect(await blocked()).toBeNull()
  })

  it('administrateur : jamais bloqué, aucun accord enregistré', async () => {
    const { vendorId } = await shop()
    m.user!.role = 'ADMIN'
    expect(await blocked()).toBeNull()
    await accept()
    expect(await rows(vendorId)).toEqual([])
  })

  it('clé existante : l’API répond sans accord', async () => {
    const { key, vendorId } = await shop()
    const res = await reportRefusal(new NextRequest('https://app.test/api/fraud/report-refusal', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ order_id: uid(), customer_phone: '0555112233' }),
    }))
    expect(res.status).toBe(200)
    expect(await rows(vendorId)).toEqual([])
    await prisma.refusalReport.deleteMany({ where: { vendorId } })
  })

  it('création depuis une application : refusée sans la case, puis compte, lien et accord ensemble', async () => {
    const email = `${uid()}@shop.test`
    const token = await connectRequest(await partner(), email)
    await prisma.partnerConnectRequest.update({ where: { tokenHash: hashToken(token) }, data: { emailVerifiedAt: new Date() } })

    expect(await authorizeConnectRequest(token, null, null)).toEqual({ ok: false, code: 'terms_required' })
    expect(await prisma.user.count({ where: { email } })).toBe(0)

    expect((await authorizeConnectRequest(token, null, null, m.version)).ok).toBe(true)
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { vendor: { include: { termsAcceptances: true, partnerLinks: true } } } })
    expect(user.vendor!.termsAcceptances.map((t) => t.version)).toEqual([m.version])
    expect(user.vendor!.partnerLinks).toHaveLength(1)
  })

  it('liaison d’un compte existant : accord demandé une fois ; lien refusé, accord non gardé', async () => {
    const [app, { userId, vendorId }] = [await partner(), await shop()]
    const first = await connectRequest(app, `${uid()}@shop.test`)
    expect(await getAuthorizeView(first, asSession(userId))).toMatchObject({ termsRequired: true })

    // Boutique déjà reliée ailleurs : la transaction est annulée, l'accord avec elle.
    const link = await prisma.partnerLink.create({ data: { partnerAppId: app.id, vendorId, externalVendorId: uid(), status: 'ACTIVE', lastAuthorizedAt: new Date() } })
    expect(await authorizeConnectRequest(first, asSession(userId), null, m.version)).toEqual({ ok: false, code: 'vendor_already_linked' })
    expect(await rows(vendorId)).toEqual([])
    await prisma.partnerLink.delete({ where: { id: link.id } })

    expect((await authorizeConnectRequest(first, asSession(userId), null, m.version)).ok).toBe(true)
    expect(await rows(vendorId)).toHaveLength(1)

    const second = await connectRequest(await partner(), `${uid()}@shop.test`)
    expect(await getAuthorizeView(second, asSession(userId))).toMatchObject({ termsRequired: false })
    expect((await authorizeConnectRequest(second, asSession(userId), null)).ok).toBe(true)
  })
})
