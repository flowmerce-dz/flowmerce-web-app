// Intégration sur base PostgreSQL RÉELLE et TEMPORAIRE : les consommations à
// usage unique (ticket, code, demande) restent atomiques sous concurrence.
//
// Ignoré sans PARTNERS_TEST_DATABASE_URL. La base doit s'appeler
// `flowmerce_partners_check` (créée par scripts/partners-db-check.mjs) : toute
// autre base est refusée, pour ne jamais écrire dans la base de développement.
//
//   node scripts/partners-db-check.mjs
//   $env:PARTNERS_TEST_DATABASE_URL = node scripts/partners-db-check.mjs --print-url
//   npx vitest run -c vitest.integration.config.ts
//   node scripts/partners-db-check.mjs --drop-only

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import type { Session } from 'next-auth'
import type { PartnerApp } from '@prisma/client'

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
vi.mock('@/lib/env', () => ({ env: { NODE_ENV: 'test', NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))
vi.mock('@/lib/logger', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/partners/mail', () => ({ sendPartnerEmail: vi.fn() }))
// Limiteur neutralisé : ces tests doivent prouver l'atomicité de la consommation
// elle-même, sans refus « rate_limited » après de nombreux appels. Le limiteur a
// ses propres tests (rate-limit.db.test.ts).
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => true) }))

import { prisma } from '@/lib/prisma'
import { createConnectRequest } from '@/lib/partners/connect-requests'
import { authorizeConnectRequest } from '@/lib/partners/authorization'
import { exchangeAuthCode } from '@/lib/partners/token-exchange'
import { createLoginTicket, consumeLoginTicket } from '@/lib/partners/login-tickets'
import { listVendorLinks, revokeLink } from '@/lib/partners/links'
import { generateToken, hashToken, pkceChallengeS256 } from '@/lib/partners/crypto'
import { TERMS_VERSION } from '@/lib/terms'

const REDIRECT_URI = 'https://partenaire.test/callback'
const PARALLEL = 10

let seq = 0
const uid = (label: string) => `${label}-${Date.now().toString(36)}-${(seq++).toString(36)}`

async function seedPartner(): Promise<PartnerApp> {
  return prisma.partnerApp.create({
    data: {
      name:         `Partenaire ${uid('p')}`,
      clientId:     generateToken('fmc'),
      secretHash:   hashToken(generateToken('fms')),
      redirectUris: [REDIRECT_URI],
      status:       'APPROVED',
    },
  })
}

async function seedVendor() {
  const user = await prisma.user.create({
    data: {
      email:    `${uid('vendeur')}@shop.test`,
      name:     'Vendeur Test',
      password: '$2b$10$abcdefghijklmnopqrstuuJ0mF3o5Qe1H8c9D2zXyWvUtSrQpOnMa',
      role:     'VENDOR',
      vendor:   { create: { companyName: 'Boutique Test', phone: '0555 00 00 00', status: 'APPROVED' } },
    },
    include: { vendor: true },
  })
  return { userId: user.id, vendorId: user.vendor!.id }
}

const sessionOf = (userId: string) => ({ user: { id: userId }, expires: '2099-01-01' }) as unknown as Session

type Prepared = { requestToken: string; verifier: string; state: string }

async function prepareRequest(partner: PartnerApp, email: string, externalVendorId: string): Promise<Prepared> {
  const verifier = generateToken('fms').replace(/^fms_/, '') // 43 caractères base64url
  const state = uid('state')
  const { requestToken } = await createConnectRequest(partner, {
    email,
    name:                  'Vendeur Test',
    phone:                 '0555 00 00 00',
    shop_name:             'Boutique Test',
    external_vendor_id:    externalVendorId,
    redirect_uri:          REDIRECT_URI,
    state,
    code_challenge:        pkceChallengeS256(verifier),
    code_challenge_method: 'S256',
  }, null)
  return { requestToken, verifier, state }
}

/** Demande + autorisation (session du vendeur) → code d'autorisation brut. */
async function authorizedCode(partner: PartnerApp, vendor: { userId: string }, externalVendorId: string) {
  const req = await prepareRequest(partner, `${uid('decl')}@shop.test`, externalVendorId)
  const res = await authorizeConnectRequest(req.requestToken, sessionOf(vendor.userId), null, TERMS_VERSION)
  if (!res.ok) throw new Error(`autorisation refusée : ${res.code}`)
  const code = new URL(res.redirectTo).searchParams.get('code')!
  return { ...req, code }
}

const exchangeInput = (p: { code: string; verifier: string; state: string }) => ({
  code: p.code, code_verifier: p.verifier, redirect_uri: REDIRECT_URI, state: p.state,
})

const partnerKeys = (partnerAppId: string, vendorId: string) =>
  prisma.apiKey.findMany({ where: { partnerAppId, vendorId } })

describe.skipIf(!DB_URL)('plateformes partenaires — base réelle (concurrence)', () => {
  beforeAll(async () => {
    // Pool chauffé : les appels parallèles partent sur des connexions ouvertes.
    await Promise.all(Array.from({ length: 20 }, () => prisma.$queryRaw`SELECT 1`))
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it(`${PARALLEL} consumeLoginTicket parallèles sur le même ticket → un seul succès`, async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const grant = await authorizedCode(partner, vendor, uid('ext'))
    const exchanged = await exchangeAuthCode(partner, exchangeInput(grant), null)
    expect(exchanged.ok).toBe(true)

    const link = await prisma.partnerLink.findUniqueOrThrow({
      where: { partnerAppId_vendorId: { partnerAppId: partner.id, vendorId: vendor.vendorId } },
    })
    const { url } = await createLoginTicket({ apiKey: { id: link.apiKeyId! }, link }, null)
    const ticket = new URL(url).searchParams.get('ticket')!

    const results = await Promise.all(Array.from({ length: PARALLEL }, () => consumeLoginTicket(ticket)))

    const ok = results.filter((r) => r.ok)
    expect(ok).toHaveLength(1)
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === 'used')).toBe(true)
    const row = await prisma.partnerLoginTicket.findUniqueOrThrow({ where: { ticketHash: hashToken(ticket) } })
    expect(row.usedAt).not.toBeNull()
    expect(await prisma.partnerAuditEvent.count({ where: { linkId: link.id, action: 'LOGIN_TICKET_USED' } })).toBe(1)
  })

  it(`${PARALLEL} exchangeAuthCode parallèles avec le même code → un seul succès, une seule clé émise`, async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const grant = await authorizedCode(partner, vendor, uid('ext'))

    const results = await Promise.all(
      Array.from({ length: PARALLEL }, () => exchangeAuthCode(partner, exchangeInput(grant), null)),
    )

    expect(results.filter((r) => r.ok)).toHaveLength(1)
    const keys = await partnerKeys(partner.id, vendor.vendorId)
    expect(keys).toHaveLength(1) // une seule clé jamais créée
    const code = await prisma.partnerAuthCode.findUniqueOrThrow({ where: { codeHash: hashToken(grant.code) } })
    expect(code.usedAt).not.toBeNull()
    expect(code.issuedApiKeyId).toBe(keys[0].id)
    const link = await prisma.partnerLink.findUniqueOrThrow({ where: { id: code.linkId } })
    expect(link.apiKeyId).toBe(keys[0].id)

    // Un appel arrivé APRÈS la validation du gagnant voit le code utilisé :
    // c'est une réutilisation (RFC 6749 §4.1.2) et la clé est révoquée, par
    // conception. Sans réutilisation détectée, la clé reste la seule active.
    const reuse = await prisma.partnerAuditEvent.count({ where: { linkId: link.id, action: 'CODE_REUSE_DETECTED' } })
    const active = keys.filter((k) => k.isActive)
    expect(active).toHaveLength(reuse === 0 ? 1 : 0)
  })

  it('2 authorizeConnectRequest parallèles sur la même demande → un seul succès, un seul code', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const req = await prepareRequest(partner, `${uid('decl')}@shop.test`, uid('ext'))

    const results = await Promise.all(
      [0, 1].map(() => authorizeConnectRequest(req.requestToken, sessionOf(vendor.userId), null, TERMS_VERSION)),
    )

    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, code: 'invalid_request' })
    const request = await prisma.partnerConnectRequest.findUniqueOrThrow({ where: { tokenHash: hashToken(req.requestToken) } })
    expect(request.usedAt).not.toBeNull()
    expect(await prisma.partnerAuthCode.count({ where: { connectRequestId: request.id } })).toBe(1)
    expect(await prisma.partnerLink.count({ where: { partnerAppId: partner.id } })).toBe(1)
  })

  it('création de compte sans adresse confirmée → refusée, aucun compte créé ni demande consommée', async () => {
    const partner = await seedPartner()
    const email = `${uid('nouveau')}@shop.test`
    const req = await prepareRequest(partner, email, uid('ext'))

    expect(await authorizeConnectRequest(req.requestToken, null, null, TERMS_VERSION)).toEqual({ ok: false, code: 'identity_required' })
    expect(await prisma.user.count({ where: { email } })).toBe(0)
    const request = await prisma.partnerConnectRequest.findUniqueOrThrow({ where: { tokenHash: hashToken(req.requestToken) } })
    expect(request.usedAt).toBeNull()
  })

  it('2 authorizeConnectRequest parallèles avec création de compte → un seul compte créé', async () => {
    const partner = await seedPartner()
    const email = `${uid('nouveau')}@shop.test`
    const req = await prepareRequest(partner, email, uid('ext'))
    // Possession de l'adresse prouvée (étape du code par e-mail).
    await prisma.partnerConnectRequest.update({
      where: { tokenHash: hashToken(req.requestToken) },
      data:  { emailVerifiedAt: new Date() },
    })

    const results = await Promise.all([0, 1].map(() => authorizeConnectRequest(req.requestToken, null, null, TERMS_VERSION)))

    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(await prisma.user.count({ where: { email } })).toBe(1)
    const request = await prisma.partnerConnectRequest.findUniqueOrThrow({ where: { tokenHash: hashToken(req.requestToken) } })
    expect(await prisma.partnerAuthCode.count({ where: { connectRequestId: request.id } })).toBe(1)
  })

  it('deux codes distincts du même lien échangés en parallèle → une seule clé partenaire active', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const ext = uid('ext')
    const first = await authorizedCode(partner, vendor, ext)
    const second = await authorizedCode(partner, vendor, ext)

    const results = await Promise.all([first, second].map((g) => exchangeAuthCode(partner, exchangeInput(g), null)))

    expect(results.every((r) => r.ok)).toBe(true)
    const keys = await partnerKeys(partner.id, vendor.vendorId)
    expect(keys).toHaveLength(2)
    const active = keys.filter((k) => k.isActive)
    expect(active).toHaveLength(1)
    const link = await prisma.partnerLink.findUniqueOrThrow({
      where: { partnerAppId_vendorId: { partnerAppId: partner.id, vendorId: vendor.vendorId } },
    })
    expect(link.apiKeyId).toBe(active[0].id)
  })

  const linkOf = (partner: PartnerApp, vendor: { vendorId: string }) =>
    prisma.partnerLink.findUniqueOrThrow({
      where: { partnerAppId_vendorId: { partnerAppId: partner.id, vendorId: vendor.vendorId } },
    })

  it('autorisation seule → aucun accès : lien non actif, sans clé, absent de la page Applications ; activé par l’échange', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const grant = await authorizedCode(partner, vendor, uid('ext'))

    expect(await linkOf(partner, vendor)).toMatchObject({ status: 'REVOKED', revokedAt: null, apiKeyId: null })
    expect(await listVendorLinks(vendor.vendorId)).toEqual([])

    expect((await exchangeAuthCode(partner, exchangeInput(grant), null)).ok).toBe(true)
    expect(await linkOf(partner, vendor)).toMatchObject({ status: 'ACTIVE', revokedAt: null, apiKeyId: expect.any(String) })
    expect(await listVendorLinks(vendor.vendorId)).toHaveLength(1)
  })

  it('lien révoqué puis ré-autorisé : reste révoqué jusqu’à l’échange ; ré-autorisation d’un lien actif : clé gardée', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const ext = uid('ext')
    await exchangeAuthCode(partner, exchangeInput(await authorizedCode(partner, vendor, ext)), null)
    const active = await linkOf(partner, vendor)

    const again = await authorizedCode(partner, vendor, ext)
    expect(await linkOf(partner, vendor)).toMatchObject({ status: 'ACTIVE', apiKeyId: active.apiKeyId })

    // Révocation APRÈS l'autorisation : le code en cours ne réactive pas le lien.
    await revokeLink(active.id, { type: 'VENDOR' }, null)
    expect(await exchangeAuthCode(partner, exchangeInput(again), null)).toEqual({ ok: false, code: 'invalid_grant' })
    expect((await linkOf(partner, vendor)).status).toBe('REVOKED')

    // Nouvelle autorisation après la révocation : l'échange réactive.
    const fresh = await authorizedCode(partner, vendor, ext)
    expect((await linkOf(partner, vendor)).status).toBe('REVOKED')
    expect((await exchangeAuthCode(partner, exchangeInput(fresh), null)).ok).toBe(true)
    expect(await linkOf(partner, vendor)).toMatchObject({ status: 'ACTIVE', revokedAt: null })
  })

  it('deuxième boutique d’un vendeur déjà relié → refusée, première intacte ; acceptée après déconnexion', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    await exchangeAuthCode(partner, exchangeInput(await authorizedCode(partner, vendor, uid('boutique-1'))), null)
    const first = await linkOf(partner, vendor)

    const second = uid('boutique-2')
    const req = await prepareRequest(partner, `${uid('decl')}@shop.test`, second)
    expect(await authorizeConnectRequest(req.requestToken, sessionOf(vendor.userId), null, TERMS_VERSION))
      .toEqual({ ok: false, code: 'vendor_already_linked' })
    expect(await linkOf(partner, vendor)).toEqual(first)

    // La demande n'est pas consommée : elle resert une fois la première déconnectée.
    await revokeLink(first.id, { type: 'VENDOR' }, null)
    expect((await authorizeConnectRequest(req.requestToken, sessionOf(vendor.userId), null, TERMS_VERSION)).ok).toBe(true)
    expect(await linkOf(partner, vendor)).toMatchObject({ externalVendorId: second, status: 'REVOKED' })
  })

  it('même vendeur, autre plateforme → les deux liaisons coexistent', async () => {
    const [a, b] = [await seedPartner(), await seedPartner()]
    const vendor = await seedVendor()
    for (const partner of [a, b]) {
      const grant = await authorizedCode(partner, vendor, uid('ext'))
      expect((await exchangeAuthCode(partner, exchangeInput(grant), null)).ok).toBe(true)
    }
    expect((await listVendorLinks(vendor.vendorId)).map((l) => l.status)).toEqual(['ACTIVE', 'ACTIVE'])
  })

  it('code d’une boutique, puis autorisation d’une autre avant l’échange → le premier code ne sert plus', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const first = await authorizedCode(partner, vendor, uid('boutique-1'))
    const ext2 = uid('boutique-2')
    const second = await authorizedCode(partner, vendor, ext2)

    expect(await exchangeAuthCode(partner, exchangeInput(first), null)).toEqual({ ok: false, code: 'invalid_grant' })
    expect((await exchangeAuthCode(partner, exchangeInput(second), null)).ok).toBe(true)
    expect(await linkOf(partner, vendor)).toMatchObject({ externalVendorId: ext2, status: 'ACTIVE' })
  })

  it(`échange d'une boutique et autorisation d'une autre en même temps (${PARALLEL} fois) → jamais une liaison active écrasée`, async () => {
    const partner = await seedPartner()

    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      const vendor = await seedVendor()
      const ext1 = uid('boutique-1')
      const first = await authorizedCode(partner, vendor, ext1)
      const ext2 = uid('boutique-2')
      const req = await prepareRequest(partner, `${uid('decl')}@shop.test`, ext2)

      const [exchanged, authorized] = await Promise.all([
        exchangeAuthCode(partner, exchangeInput(first), null),
        authorizeConnectRequest(req.requestToken, sessionOf(vendor.userId), null, TERMS_VERSION),
      ])
      const link = await linkOf(partner, vendor)

      // Un seul des deux l'emporte, et le lien décrit la boutique du gagnant.
      expect([exchanged.ok, authorized.ok].filter(Boolean)).toHaveLength(1)
      expect(link).toMatchObject(exchanged.ok
        ? { externalVendorId: ext1, status: 'ACTIVE' }
        : { externalVendorId: ext2, status: 'REVOKED', apiKeyId: null })
    }))
  })

  it('code antérieur à une déconnexion → inutilisable, même après une nouvelle connexion ; la nouvelle clé reste active', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const ext = uid('ext')
    await exchangeAuthCode(partner, exchangeInput(await authorizedCode(partner, vendor, ext)), null)

    const old = await authorizedCode(partner, vendor, ext)
    await revokeLink((await linkOf(partner, vendor)).id, { type: 'VENDOR' }, null)
    expect((await exchangeAuthCode(partner, exchangeInput(await authorizedCode(partner, vendor, ext)), null)).ok).toBe(true)
    const active = await linkOf(partner, vendor)

    expect(await exchangeAuthCode(partner, exchangeInput(old), null)).toEqual({ ok: false, code: 'invalid_grant' })
    expect(await linkOf(partner, vendor)).toMatchObject({ status: 'ACTIVE', apiKeyId: active.apiKeyId })
    expect((await partnerKeys(partner.id, vendor.vendorId)).filter((k) => k.isActive).map((k) => k.id)).toEqual([active.apiKeyId])
  })

  it('demandes différentes d’un vendeur sans liaison, autorisées en même temps → toutes acceptées, un seul lien', async () => {
    const partner = await seedPartner()

    for (let i = 0; i < PARALLEL; i++) {
      const vendor = await seedVendor()
      const ext = uid('ext')
      const requests = await Promise.all([1, 2, 3].map(() => prepareRequest(partner, `${uid('decl')}@shop.test`, ext)))
      const results = await Promise.all(requests.map((r) => authorizeConnectRequest(r.requestToken, sessionOf(vendor.userId), null, TERMS_VERSION)))
      expect(results.map((r) => r.ok)).toEqual([true, true, true])
      expect(await prisma.partnerLink.count({ where: { partnerAppId: partner.id, vendorId: vendor.vendorId } })).toBe(1)
    }
  })

  it('même boutique, deux comptes : échange de l’un et autorisation de l’autre en même temps → ni interblocage, ni accès double', async () => {
    const partner = await seedPartner()

    for (let i = 0; i < PARALLEL * 5; i++) {
      const [a, b] = [await seedVendor(), await seedVendor()]
      const ext = uid('boutique')
      const first = await authorizedCode(partner, a, ext)
      const req = await prepareRequest(partner, `${uid('decl')}@shop.test`, ext)

      // Une erreur levée (P2034) ferait échouer le test : chacun doit réussir ou être refusé proprement.
      const [exchanged, authorized] = await Promise.all([
        exchangeAuthCode(partner, exchangeInput(first), null),
        authorizeConnectRequest(req.requestToken, sessionOf(b.userId), null, TERMS_VERSION),
      ])
      expect([exchanged.ok, authorized.ok].filter(Boolean)).toHaveLength(1)
      const links = await prisma.partnerLink.findMany({ where: { partnerAppId: partner.id, externalVendorId: ext } })
      expect(links).toHaveLength(1)
      expect(links[0]).toMatchObject(exchanged.ok
        ? { vendorId: a.vendorId, status: 'ACTIVE' }
        : { vendorId: b.vendorId, status: 'REVOKED', apiKeyId: null })
    }
  }, 60_000)

  it('contrainte unique PartnerLink(partnerAppId, vendorId) effective', async () => {
    const partner = await seedPartner()
    const vendor = await seedVendor()
    const base = { partnerAppId: partner.id, vendorId: vendor.vendorId, status: 'ACTIVE' as const, lastAuthorizedAt: new Date() }
    await prisma.partnerLink.create({ data: { ...base, externalVendorId: uid('ext') } })

    await expect(
      prisma.partnerLink.create({ data: { ...base, externalVendorId: uid('ext') } }),
    ).rejects.toMatchObject({ code: 'P2002' })
    expect(await prisma.partnerLink.count({ where: { partnerAppId: partner.id, vendorId: vendor.vendorId } })).toBe(1)
  })
})
