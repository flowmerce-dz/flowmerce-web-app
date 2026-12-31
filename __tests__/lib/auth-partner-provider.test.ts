import { describe, it, expect, vi, beforeEach } from 'vitest'
import bcrypt from 'bcryptjs'
import type { Session, User } from 'next-auth'
import type { JWT } from 'next-auth/jwt'

const h = vi.hoisted(() => ({
  userFind:    vi.fn(),
  consume:     vi.fn(),
  nextAuth:    vi.fn(),
  credentials: vi.fn(),
  linkFind:    vi.fn(),
  logError:    vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: h.userFind }, partnerLink: { findUnique: h.linkFind } },
}))
vi.mock('@/lib/logger', () => ({ log: { error: h.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/partners/login-tickets', () => ({ consumeLoginTicket: (...a: unknown[]) => h.consume(...a) }))
vi.mock('@/lib/env', () => ({ env: { AUTH_SECRET: 'test-secret', NEXT_PUBLIC_BASE_URL: 'https://app.test' } }))
// lib/auth.ts est chargé avec un NextAuth factice : on n'inspecte que sa configuration.
vi.mock('next-auth', () => ({
  default: (config: unknown) => {
    h.nextAuth(config)
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }
  },
}))
vi.mock('next-auth/providers/credentials', () => ({
  default: (options: Record<string, unknown>) => {
    h.credentials(options)
    return { id: options.id ?? 'credentials', type: 'credentials', options }
  },
}))

import {
  PARTNER_SESSION_GRACE_MS,
  PARTNER_SESSION_MAX_MS,
  authorizePartnerTicket,
  authorizePassword,
  jwtCallback,
  sessionCallback,
} from '@/lib/auth-callbacks'

const consumed = {
  ok: true,
  user: {
    id: 'u1', email: 'vendeur@shop.dz', name: 'Amine', role: 'VENDOR',
    vendorId: 'v1', vendorStatus: 'PENDING',
  },
  partnerAppId: 'p1',
  linkId: 'l1',
}

const baseToken = (over: Partial<JWT> = {}) =>
  ({ sub: 'u1', name: 'Amine', email: 'vendeur@shop.dz', ...over }) as JWT

const activeLink = (over: Record<string, unknown> = {}) => ({
  status: 'ACTIVE', partnerApp: { status: 'APPROVED' }, vendor: { userId: 'u1', user: { role: 'VENDOR' } }, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
  h.linkFind.mockResolvedValue(activeLink())
  h.consume.mockResolvedValue(consumed)
  // Mot de passe jamais changé : la date lue à chaque session est nulle.
  h.userFind.mockResolvedValue({ passwordChangedAt: null })
})

describe('authorizePartnerTicket', () => {
  it('consomme le ticket et renvoie l’utilisateur avec la provenance partenaire', async () => {
    const user = await authorizePartnerTicket({ ticket: 'fmt_abc' })
    expect(h.consume).toHaveBeenCalledWith('fmt_abc')
    expect(user).toEqual({
      id: 'u1', email: 'vendeur@shop.dz', name: 'Amine', role: 'VENDOR',
      vendorId: 'v1', vendorStatus: 'PENDING',
      authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1',
    })
  })

  it.each(['invalid', 'expired', 'used', 'revoked'])('ticket refusé (%s) → null', async (reason) => {
    h.consume.mockResolvedValue({ ok: false, reason })
    expect(await authorizePartnerTicket({ ticket: 'fmt_abc' })).toBeNull()
  })

  it.each([
    ['credentials absents', undefined],
    ['ticket absent', {}],
    ['ticket vide', { ticket: '' }],
    ['ticket non textuel', { ticket: 42 }],
    ['ticket tableau', { ticket: ['fmt_a', 'fmt_b'] }],
  ])('%s → null sans accès base', async (_n, creds) => {
    expect(await authorizePartnerTicket(creds as Partial<Record<string, unknown>> | undefined)).toBeNull()
    expect(h.consume).not.toHaveBeenCalled()
  })
})

describe('jwtCallback', () => {
  it('connexion par ticket : authMethod partner, partnerAppId, partnerLinkId, vérifié maintenant', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const user = await authorizePartnerTicket({ ticket: 'fmt_abc' })
    const token = await jwtCallback({ token: baseToken(), user: user! })
    expect(token).toMatchObject({
      sub: 'u1', role: 'VENDOR', vendorId: 'v1', vendorStatus: 'PENDING',
      authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1',
      partnerCheckedAt: 1_000_000, partnerOpenedAt: 1_000_000,
    })
  })

  it('connexion par mot de passe : authMethod password, champs partenaire nuls', async () => {
    const user = { id: 'u1', email: 'a@b.dz', name: 'A', role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED' } as User
    const token = await jwtCallback({ token: baseToken(), user })
    expect(token).toMatchObject({
      role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED',
      authMethod: 'password', partnerAppId: null, partnerLinkId: null, partnerCheckedAt: null, partnerOpenedAt: null,
    })
  })

  it('mot de passe après une session partenaire : aucun champ partenaire ne survit', async () => {
    const previous = baseToken({
      role: 'VENDOR', vendorId: 'v9', vendorStatus: 'PENDING',
      authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1', partnerOpenedAt: 1_000_000,
    })
    const user = { id: 'u2', email: 'b@c.dz', name: 'B', role: 'VENDOR', vendorId: null, vendorStatus: null } as User
    const token = await jwtCallback({ token: previous, user })
    expect(token).toMatchObject({
      role: 'VENDOR', vendorId: null, vendorStatus: null,
      authMethod: 'password', partnerAppId: null, partnerLinkId: null, partnerCheckedAt: null, partnerOpenedAt: null,
    })
  })

  it('sans utilisateur (requête suivante) : lien actif → jeton conservé, date de vérification mise à jour', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(2_000_000)
    const previous = baseToken({
      role: 'VENDOR', vendorId: 'v1', vendorStatus: 'PENDING',
      authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1', partnerCheckedAt: 1_000_000, partnerOpenedAt: 1_000_000,
    })
    const token = await jwtCallback({ token: { ...previous } })
    // L'usage renouvelle la vérification, jamais la date d'ouverture.
    expect(token).toEqual({ ...previous, partnerCheckedAt: 2_000_000 })
    expect(h.linkFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'l1' } }))
  })

  describe('lecture d’une session partenaire : le lien doit rester valable', () => {
    const partnerToken = () => baseToken({
      role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED',
      authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1', partnerOpenedAt: Date.now(),
    })

    describe(`durée maximale (${PARTNER_SESSION_MAX_MS / 3_600_000} h après l’ouverture)`, () => {
      const OPENED = 1_000_000

      it('12 heures', () => {
        expect(PARTNER_SESSION_MAX_MS).toBe(43_200_000)
      })

      it('juste avant la limite → conservée, même sans cesse utilisée', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(OPENED + PARTNER_SESSION_MAX_MS)
        expect(await jwtCallback({ token: { ...partnerToken(), partnerOpenedAt: OPENED } }))
          .toMatchObject({ partnerOpenedAt: OPENED })
      })

      it('après la limite → null, sans accès base, même vérifiée à l’instant', async () => {
        const now = OPENED + PARTNER_SESSION_MAX_MS + 1
        vi.spyOn(Date, 'now').mockReturnValue(now)
        expect(await jwtCallback({ token: { ...partnerToken(), partnerOpenedAt: OPENED, partnerCheckedAt: now } })).toBeNull()
        expect(h.linkFind).not.toHaveBeenCalled()
        expect(h.userFind).not.toHaveBeenCalled()
      })

      it('jeton d’avant cette limite (sans date d’ouverture) → null : il faut rouvrir depuis la plateforme', async () => {
        expect(await jwtCallback({ token: { ...partnerToken(), partnerOpenedAt: undefined } })).toBeNull()
      })
    })

    it.each([
      ['lien révoqué', activeLink({ status: 'REVOKED' })],
      ['partenaire suspendu', activeLink({ partnerApp: { status: 'SUSPENDED' } })],
      ['lien du vendeur d’un autre utilisateur', activeLink({ vendor: { userId: 'u2', user: { role: 'VENDOR' } } })],
      ['lien introuvable', null],
    ])('%s → null (session invalidée)', async (_label, link) => {
      h.linkFind.mockResolvedValue(link)
      expect(await jwtCallback({ token: partnerToken() })).toBeNull()
    })

    it('sans partnerLinkId → null, sans accès base', async () => {
      expect(await jwtCallback({ token: { ...partnerToken(), partnerLinkId: null } })).toBeNull()
      expect(h.linkFind).not.toHaveBeenCalled()
    })

    describe('base indisponible : refus par défaut, sauf vérification réussie récente', () => {
      const NOW = 10_000_000

      beforeEach(() => {
        h.linkFind.mockRejectedValue(new Error('db down'))
        vi.spyOn(Date, 'now').mockReturnValue(NOW)
      })

      it(`vérifiée il y a moins de ${PARTNER_SESSION_GRACE_MS / 1000} s → jeton conservé tel quel`, async () => {
        const previous = { ...partnerToken(), partnerCheckedAt: NOW - PARTNER_SESSION_GRACE_MS + 1 }
        expect(await jwtCallback({ token: { ...previous } })).toEqual(previous)
        expect(h.logError).toHaveBeenCalledWith(
          'partners.session_check_error',
          expect.objectContaining({ partnerLinkId: 'l1' }),
        )
      })

      it('vérification trop ancienne → null (session fermée)', async () => {
        const previous = { ...partnerToken(), partnerCheckedAt: NOW - PARTNER_SESSION_GRACE_MS - 1 }
        expect(await jwtCallback({ token: previous })).toBeNull()
      })

      it('jamais vérifiée (jeton sans date) → null', async () => {
        expect(await jwtCallback({ token: partnerToken() })).toBeNull()
      })

      it('date dans le futur (jeton forgé ou horloge décalée) → null', async () => {
        const previous = { ...partnerToken(), partnerCheckedAt: NOW + 60_000 }
        expect(await jwtCallback({ token: previous })).toBeNull()
      })
    })

    it('session mot de passe : jamais de lecture du lien partenaire', async () => {
      const previous = baseToken({
        role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED',
        authMethod: 'password', partnerAppId: null, partnerLinkId: null,
      })
      expect(await jwtCallback({ token: { ...previous } })).toEqual(previous)
      expect(h.linkFind).not.toHaveBeenCalled()
    })

    it('jeton antérieur aux plateformes (sans authMethod) : jamais de lecture du lien partenaire', async () => {
      const previous = baseToken({ role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED' })
      expect(await jwtCallback({ token: { ...previous } })).toEqual(previous)
      expect(h.linkFind).not.toHaveBeenCalled()
    })

    it('à la connexion par ticket : pas de revérification (le ticket vient d’être validé)', async () => {
      const user = await authorizePartnerTicket({ ticket: 'fmt_abc' })
      await jwtCallback({ token: baseToken(), user: user! })
      expect(h.linkFind).not.toHaveBeenCalled()
    })
  })
})

describe('jwtCallback : mot de passe changé depuis l’ouverture de la session', () => {
  const BEFORE = new Date('2026-12-01T10:00:00.000Z')
  const AFTER  = new Date('2026-12-31T10:00:00.123Z')
  const session = (over: Partial<JWT> = {}) => baseToken({
    role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED', authMethod: 'password',
    partnerAppId: null, partnerLinkId: null, passwordChangedAt: null, ...over,
  })
  const partner = (over: Partial<JWT> = {}) => session({
    authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1', partnerOpenedAt: Date.now(), ...over,
  })

  it('la connexion copie dans le jeton la date lue avec le mot de passe', async () => {
    h.userFind.mockResolvedValue({
      id: 'u1', email: 'a@b.dz', name: 'A', role: 'VENDOR', password: bcrypt.hashSync('bon-mot-de-passe', 4),
      passwordChangedAt: AFTER, vendor: { id: 'v1', status: 'APPROVED' },
    })
    const user = await authorizePassword({ email: 'a@b.dz', password: 'bon-mot-de-passe' })
    const token = await jwtCallback({ token: baseToken({ passwordChangedAt: BEFORE.getTime() }), user: user! })
    expect(token!.passwordChangedAt).toBe(AFTER.getTime())
    // Et la session ouverte après le changement est valable.
    expect(await jwtCallback({ token: token! })).toEqual(token)
  })

  it('le ticket partenaire aussi', async () => {
    h.consume.mockResolvedValue({ ...consumed, user: { ...consumed.user, passwordChangedAt: AFTER } })
    const user = await authorizePartnerTicket({ ticket: 'fmt_abc' })
    expect((await jwtCallback({ token: baseToken(), user: user! }))!.passwordChangedAt).toBe(AFTER.getTime())
  })

  it.each([
    ['ouverte avant ce champ (jeton sans date)', undefined],
    ['mot de passe jamais changé à la connexion', null],
    ['mot de passe déjà changé une fois', BEFORE.getTime()],
  ])('session %s → fermée après un changement', async (_n, known) => {
    h.userFind.mockResolvedValue({ passwordChangedAt: AFTER })
    expect(await jwtCallback({ token: session({ passwordChangedAt: known }) })).toBeNull()
  })

  it('session ouverte avant ce champ : valable tant que le mot de passe n’a pas changé', async () => {
    const token = session({ passwordChangedAt: undefined })
    expect(await jwtCallback({ token })).toEqual(token)
  })

  it('une seule lecture, par clé primaire', async () => {
    await jwtCallback({ token: session() })
    expect(h.userFind.mock.calls).toEqual([[{ where: { id: 'u1' }, select: { passwordChangedAt: true } }]])
  })

  it('session partenaire : fermée aussi, même avec un lien actif', async () => {
    h.userFind.mockResolvedValue({ passwordChangedAt: AFTER })
    expect(await jwtCallback({ token: partner() })).toBeNull()
    expect(await jwtCallback({ token: partner({ passwordChangedAt: AFTER.getTime() }) })).not.toBeNull()
  })

  it('compte supprimé → session fermée', async () => {
    h.userFind.mockResolvedValue(null)
    expect(await jwtCallback({ token: session() })).toBeNull()
  })

  it('base indisponible → session gardée telle quelle, erreur journalisée sans email', async () => {
    h.userFind.mockRejectedValue(new Error('db down vendeur@shop.dz'))
    const token = session()
    expect(await jwtCallback({ token })).toEqual(token)
    expect(h.logError).toHaveBeenCalledWith('auth.password_check_error', { userId: 'u1', err: 'Error' })
  })
})

describe('sessionCallback', () => {
  it('expose authMethod, partnerAppId et partnerLinkId', async () => {
    const token = baseToken({
      role: 'VENDOR', vendorId: 'v1', vendorStatus: 'PENDING',
      authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1',
    })
    const session = { user: { email: 'vendeur@shop.dz', name: 'Amine' }, expires: '2099-01-01' } as Session
    const out = await sessionCallback({ session, token })
    expect(out.user).toEqual({
      id: 'u1', email: 'vendeur@shop.dz', name: 'Amine', role: 'VENDOR',
      vendorId: 'v1', vendorStatus: 'PENDING',
      authMethod: 'partner', partnerAppId: 'p1', partnerLinkId: 'l1',
    })
  })

  it('jeton antérieur aux plateformes (sans champs partenaire) → session par mot de passe', async () => {
    const token = baseToken({ role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED' })
    const session = { user: { email: 'vendeur@shop.dz', name: 'Amine' }, expires: '2099-01-01' } as Session
    const out = await sessionCallback({ session, token })
    expect(out.user).toMatchObject({ authMethod: 'password', partnerAppId: null, partnerLinkId: null })
  })

  it('jeton sans sub → erreur (comportement existant)', async () => {
    const session = { user: { email: 'x', name: 'x' }, expires: '2099-01-01' } as Session
    await expect(sessionCallback({ session, token: {} as JWT })).rejects.toThrow('token.sub missing')
  })
})

describe('authorizePassword (fournisseur mot de passe inchangé)', () => {
  const HASH = bcrypt.hashSync('bon-mot-de-passe', 4)
  const dbUser = (over: Record<string, unknown> = {}) => ({
    id: 'u1', email: 'a@b.dz', name: 'A', role: 'VENDOR', password: HASH,
    vendor: { id: 'v1', status: 'APPROVED' }, ...over,
  })

  it('identifiants valides → utilisateur (sans champ partenaire)', async () => {
    h.userFind.mockResolvedValue(dbUser())
    const user = await authorizePassword({ email: 'a@b.dz', password: 'bon-mot-de-passe' })
    expect(user).toEqual({
      id: 'u1', email: 'a@b.dz', name: 'A', role: 'VENDOR', vendorId: 'v1', vendorStatus: 'APPROVED',
    })
    expect(h.userFind).toHaveBeenCalledWith({ where: { email: 'a@b.dz' }, include: { vendor: true } })
    const token = await jwtCallback({ token: baseToken(), user: user! })
    expect(token).toMatchObject({ authMethod: 'password', partnerAppId: null, partnerLinkId: null })
  })

  it('compte sans mot de passe (créé par une plateforme) → refus', async () => {
    h.userFind.mockResolvedValue(dbUser({ password: null }))
    expect(await authorizePassword({ email: 'a@b.dz', password: 'bon-mot-de-passe' })).toBeNull()
  })

  it('mauvais mot de passe → refus', async () => {
    h.userFind.mockResolvedValue(dbUser())
    expect(await authorizePassword({ email: 'a@b.dz', password: 'faux' })).toBeNull()
  })

  it('utilisateur inconnu → refus', async () => {
    h.userFind.mockResolvedValue(null)
    expect(await authorizePassword({ email: 'a@b.dz', password: 'x' })).toBeNull()
  })

  it('utilisateur sans vendeur → vendorId et vendorStatus nuls', async () => {
    h.userFind.mockResolvedValue(dbUser({ role: 'ADMIN', vendor: null }))
    expect(await authorizePassword({ email: 'a@b.dz', password: 'bon-mot-de-passe' })).toEqual({
      id: 'u1', email: 'a@b.dz', name: 'A', role: 'ADMIN', vendorId: null, vendorStatus: null,
    })
  })

  it.each([
    ['sans credentials', undefined],
    ['sans email', { password: 'x' }],
    ['sans mot de passe', { email: 'a@b.dz' }],
  ])('%s → null sans accès base', async (_n, creds) => {
    expect(await authorizePassword(creds as Partial<Record<string, unknown>> | undefined)).toBeNull()
    expect(h.userFind).not.toHaveBeenCalled()
  })
})

describe('lib/auth.ts : configuration NextAuth', () => {
  it('déclare les fournisseurs credentials et partner-ticket et branche les callbacks', async () => {
    await import('@/lib/auth')
    expect(h.nextAuth).toHaveBeenCalledTimes(1)
    const config = h.nextAuth.mock.calls[0][0]

    expect(config.session).toEqual({ strategy: 'jwt' })
    expect(config.providers.map((p: { id: string }) => p.id)).toEqual(['credentials', 'partner-ticket'])

    const [password, ticket] = h.credentials.mock.calls.map((c) => c[0])
    expect(password.name).toBe('credentials')
    expect(Object.keys(password.credentials)).toEqual(['email', 'password'])
    expect(password.authorize).toBe(authorizePassword)
    expect(ticket.id).toBe('partner-ticket')
    expect(Object.keys(ticket.credentials)).toEqual(['ticket'])
    expect(ticket.authorize).toBe(authorizePartnerTicket)

    // Comme avant : les callbacks remplacent ceux d'auth.config (utilisés par proxy.ts).
    expect(config.callbacks).toEqual({ jwt: jwtCallback, session: sessionCallback })
    expect(config.pages).toEqual({ signIn: '/auth/login' })
  })
})
