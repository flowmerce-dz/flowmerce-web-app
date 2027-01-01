// Extension WooCommerce (plateforme publique) sur base PostgreSQL RÉELLE et TEMPORAIRE :
// tout le parcours par les vraies routes, sans aucun secret.
//
// Mêmes règles que partners.db.test.ts : ignoré sans PARTNERS_TEST_DATABASE_URL, et toute
// autre base que `flowmerce_partners_check` est refusée.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Session } from 'next-auth'
import type { PartnerApp } from '@prisma/client'

const DB_URL = process.env.PARTNERS_TEST_DATABASE_URL
const BASE = 'https://app.test'
const RELAY = `${BASE}/connect/retour-boutique`

const h = vi.hoisted(() => ({ session: null as unknown }))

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
vi.mock('@/lib/env', () => ({ env: { NODE_ENV: 'test', NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))
vi.mock('@/lib/logger', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/partners/mail', () => ({ sendPartnerEmail: vi.fn() }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: async () => h.session }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
// Dépôt d'une réclamation : aucun e-mail ni message ne part, et after() exige un contexte
// de requête Next, absent en test.
vi.mock('@/lib/services/notification', () => ({ notifyCustomer: async () => {}, notifyVendorNewClaim: async () => {} }))
vi.mock('@/lib/telegram/notify', () => ({ telegramNotifyVendorNewClaim: async () => {} }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => { void task() },
}))

import { prisma } from '@/lib/prisma'
import { POST as requestConnection } from '@/app/api/partners/connect-requests/route'
import { POST as exchangeCode } from '@/app/api/partners/token/route'
import { GET as readStatus } from '@/app/api/partners/status/route'
import { GET as readRefusals, POST as reportRefusal } from '@/app/api/fraud/report-refusal/route'
import { POST as cancelRefusal } from '@/app/api/fraud/report-refusal/cancel/route'
import { POST as openReturnForm } from '@/app/api/return-sessions/route'
import { POST as submitClaim } from '@/app/api/v1/returns/route'
import { cutLinkAction } from '@/app/admin/partenaires/actions'
import { authorizeConnectRequest } from '@/lib/partners/authorization'
import { generateToken, hashToken, pkceChallengeS256 } from '@/lib/partners/crypto'
import { TERMS_VERSION } from '@/lib/terms'

let seq = 0
const uid = (label: string) => `${label}-${Date.now().toString(36)}-${(seq++).toString(36)}`
const sessionOf = (userId: string) => ({ user: { id: userId }, expires: '2099-01-01' }) as unknown as Session

function seedPlatform(): Promise<PartnerApp> {
  return prisma.partnerApp.create({
    data: {
      name:         `WooCommerce ${uid('p')}`,
      clientId:     generateToken('fmc'),
      secretHash:   hashToken(generateToken('fms')),
      redirectUris: [RELAY],
      status:       'APPROVED',
    },
  })
}

async function seedVendor(): Promise<string> {
  const { id } = await prisma.user.create({
    data: {
      email:  `${uid('vendeur')}@shop.test`,
      name:   'Vendeur Test',
      role:   'VENDOR',
      vendor: {
        create: {
          companyName: 'Boutique Test', phone: '0555 00 00 00', status: 'APPROVED',
          returnPolicy: { create: { maxClaimDays: 14 } },
        },
      },
    },
  })
  return id
}

/** Adresse neuve, dans un sous-dossier, et l'identifiant que l'extension envoie. */
function newStore() {
  const host = `${uid('boutique')}.dz`
  return { host, id: `${host}/shop~AAAAAAAAAAAAAAAAAAAAAA` }
}

/** Appels du serveur WordPress : `client_id` et secret vide, puis la clé de la boutique. */
function post(path: string, auth: { app: PartnerApp } | { key: string }, body: unknown) {
  return new NextRequest(`${BASE}${path}`, {
    method:  'POST',
    headers: {
      'content-type':    'application/json',
      'x-forwarded-for': '41.96.0.10',
      ...('app' in auth
        ? { authorization: `Basic ${Buffer.from(`${auth.app.clientId}:`).toString('base64')}` }
        : { 'x-api-key': auth.key }),
    },
    body: JSON.stringify(body),
  })
}

/** Demande de l'extension, puis « Autoriser » par ce vendeur. */
async function authorize(app: PartnerApp, userId: string, storeId: string) {
  const verifier = generateToken('fms').slice(4)
  const state = uid('state')
  const created = await requestConnection(post('/api/partners/connect-requests', { app }, {
    email:                 `${uid('marchand')}@shop.test`,
    name:                  'Vendeur Test',
    phone:                 '0555 00 00 00',
    shop_name:             'Boutique Test',
    external_vendor_id:    storeId,
    redirect_uri:          RELAY,
    state,
    code_challenge:        pkceChallengeS256(verifier),
    code_challenge_method: 'S256',
  }))
  expect(created.status).toBe(201)
  const { request_token: token } = await created.json()
  return { result: await authorizeConnectRequest(token, sessionOf(userId), null, TERMS_VERSION), verifier, state }
}

/** Connexion complète, jusqu'à la clé de la boutique. */
async function connect(app: PartnerApp, userId: string, storeId: string) {
  const { result, verifier, state } = await authorize(app, userId, storeId)
  if (!result.ok) throw new Error(`autorisation refusée : ${result.code}`)
  const relay = new URL(result.redirectTo)
  const relayed = new URLSearchParams(relay.hash.slice(1))
  const res = await exchangeCode(post('/api/partners/token', { app }, {
    code: relayed.get('code'), code_verifier: verifier, redirect_uri: RELAY, state,
  }))
  expect(res.status).toBe(200)
  const { access_key: key, link_id: linkId } = await res.json()
  return { key: key as string, linkId: linkId as string, state, relay, relayed }
}

const status = (key: string) =>
  readStatus(new NextRequest(`${BASE}/api/partners/status`, { headers: { 'x-api-key': key } }))

const refusal = (key: string, orderId: string) =>
  reportRefusal(post('/api/fraud/report-refusal', { key }, { customer_phone: '0555112233', order_id: orderId }))

async function refusals(key: string, orderId: string): Promise<unknown[]> {
  const res = await readRefusals(new NextRequest(`${BASE}/api/fraud/report-refusal?order_id=${orderId}`, { headers: { 'x-api-key': key } }))
  return (await res.json()).reports
}

describe.skipIf(!DB_URL)('extension WooCommerce sur PostgreSQL', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', BASE)
    h.session = null
  })
  afterAll(() => prisma.$disconnect())

  it('sans secret : le code part vers la seule adresse de la boutique, et donne une clé qui marche', async () => {
    const store = newStore()
    const { key, state, relay, relayed } = await connect(await seedPlatform(), await seedVendor(), store.id)

    expect(`${relay.origin}${relay.pathname}${relay.search}`).toBe(RELAY)
    expect(Object.fromEntries(relayed)).toEqual({
      code: expect.stringMatching(/^fma_/), state, boutique: `https://${store.host}`,
    })
    expect(await (await status(key)).json()).toMatchObject({ partner: { status: 'APPROVED' }, link: { status: 'ACTIVE' } })
  })

  it('refus à la livraison : signalé, relu, annulé', async () => {
    const { key } = await connect(await seedPlatform(), await seedVendor(), newStore().id)

    expect((await refusal(key, 'WC-ABCD-12-0')).status).toBe(200)
    expect(await refusals(key, 'WC-ABCD-12-0')).toHaveLength(1)

    const cancelled = await cancelRefusal(post('/api/fraud/report-refusal/cancel', { key }, { order_id: 'WC-ABCD-12-0' }))
    expect(await cancelled.json()).toEqual({ ok: true, cancelled: true })
    expect(await refusals(key, 'WC-ABCD-12-0')).toEqual([])
  })

  it('100 nouveaux refus par jour : le 101e attend, renvoyer un ancien reste possible', async () => {
    const { key } = await connect(await seedPlatform(), await seedVendor(), newStore().id)

    // Dix à la fois : cent transactions d'un coup attendraient trop longtemps une connexion.
    for (let i = 0; i < 100; i += 10) {
      const sent = await Promise.all(Array.from({ length: 10 }, (_, j) => refusal(key, `WC-ABCD-${i + j}-0`)))
      expect(sent.map((r) => r.status)).toEqual(Array(10).fill(200))
    }

    expect((await refusal(key, 'WC-ABCD-100-0')).status).toBe(429)
    expect((await refusal(key, 'WC-ABCD-0-0')).status).toBe(200)
  })

  it.each([
    { cas: 'livrée il y a 2 jours : acceptée',  livraison: new Date(Date.now() - 2 * 86_400_000), refusee: false },
    { cas: 'livraison inconnue : hors délai',   livraison: null,                                  refusee: true },
  ])('réclamation d’une commande de 22 jours, délai de 14, $cas', async ({ livraison, refusee }) => {
    const vendorUserId = await seedVendor()
    const { key } = await connect(await seedPlatform(), vendorUserId, newStore().id)
    const orderId = uid('WC')

    const opened = await openReturnForm(post('/api/return-sessions', { key }, {
      order_id:       orderId,
      customer_email: 'client@shop.test',
      customer_name:  'Client Test',
      product_name:   'Robe',
      order_date:     new Date(Date.now() - 22 * 86_400_000).toISOString(),
      delivery_date:  livraison?.toISOString(),
    }))
    expect(opened.status).toBe(201)
    const { token, out_of_window } = await opened.json()
    expect(out_of_window).toBe(refusee)

    const submitted = await submitClaim(new NextRequest(`${BASE}/api/v1/returns`, {
      method:  'POST',
      headers: { 'content-type': 'application/json', 'x-return-token': token },
      body:    JSON.stringify({
        answers: { reason: 'Produit défectueux', desired_resolution: 'REFUND', data_consent: true },
      }),
    }))
    expect(submitted.status).toBe(201)
    expect(await prisma.claim.findFirst({ where: { vendor: { userId: vendorUserId } } })).toMatchObject({
      orderId, policyRejected: refusee, deliveryDate: livraison,
    })
  })

  it('boutique associée à un autre compte : bloquée, puis libérée par « Couper la liaison »', async () => {
    const app = await seedPlatform()
    const store = newStore()
    const fraud = await connect(app, await seedVendor(), store.id)
    const merchant = await seedVendor()

    expect((await authorize(app, merchant, store.id)).result).toEqual({ ok: false, code: 'external_vendor_already_linked' })

    const admin = await prisma.user.create({ data: { email: `${uid('admin')}@flowmerce.test`, name: 'Admin', role: 'ADMIN' } })
    h.session = sessionOf(admin.id)
    expect(await cutLinkAction(app.id, fraud.linkId)).toEqual({ success: true })

    expect((await status(fraud.key)).status).toBe(401)
    expect((await refusal(fraud.key, 'WC-ABCD-1-0')).status).toBe(401)
    expect(await prisma.partnerAuditEvent.findFirst({ where: { linkId: fraud.linkId, action: 'LINK_REVOKED' } }))
      .toMatchObject({ actorType: 'ADMIN', actorId: admin.id })

    const { key } = await connect(app, merchant, store.id)
    expect((await status(key)).status).toBe(200)
  })
})
