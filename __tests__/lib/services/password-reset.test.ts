// Mot de passe oublié : demande, lien, changement, sessions.
//
// `VerificationToken` et `User` sont simulés en mémoire, avec la vraie logique
// de hachage, les vraies actions et le vrai callback de session. Les envois
// simultanés sont aussi vérifiés sur PostgreSQL
// (__tests__/integration/password-reset.db.test.ts).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcryptjs'
import type { JWT } from 'next-auth/jwt'
import { renderToStaticMarkup } from 'react-dom/server'

type TokenRow = { identifier: string; token: string; expires: Date }
type UserRow  = { id: string; email: string; name: string; role: string; password: string | null; passwordChangedAt: Date | null; vendor: null }

const h = vi.hoisted(() => ({
  db:        { tokens: [] as unknown[], users: [] as unknown[] },
  deferred:  [] as Array<() => Promise<void>>,
  sendEmail: vi.fn(),
  rateLimit: vi.fn(),
  log:       { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
const db = h.db as { tokens: TokenRow[]; users: UserRow[] }

vi.mock('@/lib/prisma', () => {
  const matches = (row: TokenRow, w: { identifier?: string; token?: string; expires?: { gt: Date } }) =>
    (w.identifier === undefined || row.identifier === w.identifier)
    && (w.token === undefined || row.token === w.token)
    && (w.expires === undefined || row.expires > w.expires.gt)
  const prisma = {
    $transaction: (cb: (tx: unknown) => unknown) => cb(prisma),
    $executeRaw:  vi.fn(async () => 1),
    verificationToken: {
      create:     async ({ data }: { data: TokenRow }) => { db.tokens.push({ ...data }); return data },
      findUnique: async ({ where }: { where: { token: string } }) => db.tokens.find((t) => t.token === where.token) ?? null,
      deleteMany: async ({ where }: { where: Parameters<typeof matches>[1] }) => {
        const before = db.tokens.length
        db.tokens = db.tokens.filter((t) => !matches(t, where))
        return { count: before - db.tokens.length }
      },
    },
    user: {
      // Comme ILIKE : insensible à la casse, `_` vaut n'importe quel caractère.
      findMany: async ({ where }: { where: { email: { equals: string } } }) => {
        const re = new RegExp(`^${where.email.equals.replace(/[.+]/g, '\\$&').replace(/_/g, '.')}$`, 'i')
        return db.users.filter((u) => re.test(u.email))
      },
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) =>
        db.users.find((u) => (where.id ? u.id === where.id : u.email === where.email)) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<UserRow> }) =>
        Object.assign(db.users.find((u) => u.id === where.id)!, data),
    },
  }
  return { prisma }
})
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.rateLimit }))
vi.mock('@/lib/logger', () => ({ log: h.log }))
vi.mock('@/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendEmail: h.sendEmail,
}))
vi.mock('@/lib/partners/login-tickets', () => ({ consumeLoginTicket: vi.fn() }))
vi.mock('next/server', () => ({ after: (task: () => Promise<void>) => { h.deferred.push(task) } }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }) }))
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(`NEXT_REDIRECT:${url}`) } }))

import { forgotPasswordAction } from '@/app/auth/mot-de-passe-oublie/actions'
import { newPasswordAction } from '@/app/auth/nouveau-mot-de-passe/[token]/actions'
import NewPasswordPage from '@/app/auth/nouveau-mot-de-passe/[token]/page'
import { authorizePassword, jwtCallback } from '@/lib/auth-callbacks'
import { acceptInvitation, checkInvitation, hashInvitationToken } from '@/lib/services/invitation'
import { checkPasswordReset, resetPassword } from '@/lib/services/password-reset'

const HOUR = 3600 * 1000
const EMAIL = 'amina@example.com'
const OLD = 'ancien-mot-de-passe'
const NEW = 'nouveau-mot-de-passe'
const OLD_HASH = bcrypt.hashSync(OLD, 4)

const user = (over: Partial<UserRow> = {}): UserRow =>
  ({ id: 'u1', email: EMAIL, name: 'Amina', role: 'VENDOR', password: OLD_HASH, passwordChangedAt: null, vendor: null, ...over })

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}
/** Exécute les tâches planifiées après la réponse. */
const flush = async () => { for (const task of h.deferred.splice(0)) await task() }
const ask = async (email = EMAIL) => {
  const state = await forgotPasswordAction({}, form({ email }))
  await flush()
  return state
}
const lastMail = () => h.sendEmail.mock.calls.at(-1)![0] as { to: string; subject: string; text: string; html: string; privateLog?: boolean }
const tokenIn = (text: string, path = '/auth/nouveau-mot-de-passe/') => text.split(path)[1].split(/\s/)[0]
const askToken = async () => { await ask(); return tokenIn(lastMail().text) }
const submit = (token: string, password = NEW, confirm = password) => newPasswordAction(token, {}, form({ password, confirm }))
const invite = (expires = new Date(Date.now() + 48 * HOUR)) => {
  db.tokens.push({ identifier: 'invite:u1', token: hashInvitationToken('jeton-invitation'), expires })
  return 'jeton-invitation'
}
const allLogs = () => JSON.stringify(Object.values(h.log).flatMap((f) => f.mock.calls))
const hasPassword = (password: string) => bcrypt.compare(password, db.users[0].password ?? '')

beforeEach(() => {
  vi.clearAllMocks()
  h.deferred.length = 0
  h.rateLimit.mockResolvedValue(true)
  h.sendEmail.mockResolvedValue(undefined)
  db.tokens = []
  db.users = [user()]
})

describe('demande', () => {
  it('compte connu et inconnu : même réponse, aucune lecture ni envoi avant elle', async () => {
    const known = await forgotPasswordAction({}, form({ email: EMAIL }))
    const unknown = await forgotPasswordAction({}, form({ email: 'inconnu@example.com' }))
    expect(known).toEqual({ sent: true })
    expect(unknown).toEqual(known)
    // Même travail planifié dans les deux cas, rien de fait.
    expect(h.deferred).toHaveLength(2)
    expect(db.tokens).toHaveLength(0)
    expect(h.sendEmail).not.toHaveBeenCalled()

    await flush()
    expect(h.sendEmail).toHaveBeenCalledTimes(1)
    expect(lastMail()).toMatchObject({ to: EMAIL, privateLog: true })
  })

  it('jeton haché en base, valable 1 heure', async () => {
    const token = await askToken()
    expect(db.tokens).toEqual([{ identifier: 'reset:u1', token: hashInvitationToken(token), expires: expect.any(Date) }])
    const ttl = db.tokens[0].expires.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(HOUR - 5_000)
    expect(ttl).toBeLessThanOrEqual(HOUR)
    expect(lastMail().text).toContain('valable 1 heure')
  })

  it('adresse mal formée : signalée, rien n’est compté', async () => {
    expect(await ask('pas-un-email')).toEqual({ error: 'Saisissez une adresse email valide.' })
    expect(h.rateLimit).not.toHaveBeenCalled()
  })

  it('limites : 10 par heure par IP, 3 par heure par adresse hachée (casse ignorée)', async () => {
    await ask(` ${EMAIL.toUpperCase()} `)
    const [ip, email] = h.rateLimit.mock.calls
    expect(ip).toEqual(['password-reset:ip:203.0.113.5', 10, HOUR])
    expect(email).toEqual([`password-reset:email:${hashInvitationToken(EMAIL)}`, 3, HOUR])
  })

  it.each(['ip', 'email'])('limite %s atteinte : même réponse, aucun envoi', async (scope) => {
    h.rateLimit.mockImplementation(async (key: string) => !key.startsWith(`password-reset:${scope}:`))
    expect(await ask()).toEqual({ sent: true })
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(db.tokens).toHaveLength(0)
  })

  it('casse différente : le compte est trouvé ; `_` n’est pas un joker', async () => {
    await ask('Amina@Example.com')
    expect(lastMail().to).toBe(EMAIL)
    h.sendEmail.mockClear()
    await ask('amin_@example.com')
    expect(h.sendEmail).not.toHaveBeenCalled()
  })

  it('comptes ne différant que par la casse : seule l’adresse exacte compte', async () => {
    db.users.push(user({ id: 'u2', email: 'Amina@example.com' }))
    await ask('AMINA@example.com')
    expect(h.sendEmail).not.toHaveBeenCalled()
    await ask('Amina@example.com')
    expect(db.tokens.map((t) => t.identifier)).toEqual(['reset:u2'])
  })

  it('échec d’envoi : même réponse, journal sans adresse ni message', async () => {
    h.sendEmail.mockRejectedValue(new Error(`550 <${EMAIL}> rejected`))
    expect(await ask()).toEqual({ sent: true })
    expect(h.log.error).toHaveBeenCalledWith('password_reset.send_error', { step: 'send', userId: 'u1', err: 'Error' })
    expect(allLogs()).not.toContain(EMAIL)
  })
})

describe('compte sans mot de passe, invitation en attente', () => {
  it('compte créé par une plateforme : le lien définit un premier mot de passe', async () => {
    db.users[0].password = null
    const token = await askToken()
    expect(lastMail().text).toContain('n’a pas encore de mot de passe')
    await expect(submit(token)).rejects.toThrow('NEXT_REDIRECT:/auth/login?reset=1')
    expect(await hasPassword(NEW)).toBe(true)
  })

  it.each([
    ['en attente', new Date(Date.now() + HOUR)],
    ['expirée', new Date(Date.now() - HOUR)],
  ])('invitation %s : renvoyée, aucun lien de changement', async (_n, expires) => {
    const old = invite(expires)
    expect(await ask()).toEqual({ sent: true })
    expect(db.tokens.map((t) => t.identifier)).toEqual(['invite:u1'])
    expect(lastMail()).toMatchObject({ subject: 'Votre compte Flowmerce est prêt', privateLog: true })
    expect(await checkInvitation(old)).toEqual({ ok: false, reason: 'INVALID' })
    expect(await checkInvitation(tokenIn(lastMail().text, '/invite/'))).toEqual({ ok: true, userId: 'u1' })
  })
})

describe('lien', () => {
  it('changement réussi : mot de passe remplacé, retour à la connexion, email d’alerte après la réponse', async () => {
    const token = await askToken()
    h.sendEmail.mockClear()
    await expect(submit(token)).rejects.toThrow('NEXT_REDIRECT:/auth/login?reset=1')
    expect(await hasPassword(NEW)).toBe(true)
    expect(bcrypt.getRounds(db.users[0].password!)).toBe(12)
    expect(db.tokens).toHaveLength(0)

    expect(h.sendEmail).not.toHaveBeenCalled()
    await flush()
    expect(lastMail()).toMatchObject({ to: EMAIL, subject: 'Votre mot de passe Flowmerce a été modifié', privateLog: true })
  })

  it('email d’alerte en échec : le changement reste acquis, rien ne fuit', async () => {
    const token = await askToken()
    h.sendEmail.mockRejectedValue(new Error(EMAIL))
    await expect(submit(token)).rejects.toThrow('NEXT_REDIRECT')
    await flush()
    expect(await hasPassword(NEW)).toBe(true)
    expect(h.log.error).toHaveBeenCalledWith('password_reset.notice_error', { userId: 'u1', err: 'Error' })
  })

  it('expiré : refusé, mot de passe inchangé', async () => {
    const token = await askToken()
    db.tokens[0].expires = new Date(Date.now() - 1)
    expect(await submit(token)).toEqual({ linkDead: true, error: 'Ce lien a expiré.' })
    expect(await hasPassword(OLD)).toBe(true)
  })

  it('déjà utilisé : refusé', async () => {
    const token = await askToken()
    await expect(submit(token)).rejects.toThrow('NEXT_REDIRECT')
    expect(await submit(token, 'encore-un-autre')).toEqual({ linkDead: true, error: 'Ce lien n’est plus valide.' })
    expect(await hasPassword(NEW)).toBe(true)
  })

  it('remplacé par un plus récent : seul le dernier fonctionne', async () => {
    const first = await askToken()
    const second = await askToken()
    expect(db.tokens).toHaveLength(1)
    expect(await submit(first)).toMatchObject({ linkDead: true })
    await expect(submit(second)).rejects.toThrow('NEXT_REDIRECT')
  })

  it('deux envois simultanés du même lien : un seul aboutit', async () => {
    const token = await askToken()
    const results = await Promise.all([resetPassword(token, NEW), resetPassword(token, 'autre-mot-de-passe')])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'INVALID' }])
  })

  it('jeton d’invitation refusé ici, jeton de changement refusé à l’invitation', async () => {
    const invitation = invite()
    expect(await checkPasswordReset(invitation)).toEqual({ ok: false, reason: 'INVALID' })
    expect(await submit(invitation)).toMatchObject({ linkDead: true })
    expect(await checkInvitation(invitation)).toMatchObject({ ok: true })

    db.tokens = []
    const reset = await askToken()
    expect(await checkInvitation(reset)).toEqual({ ok: false, reason: 'INVALID' })
    expect(await acceptInvitation(reset, NEW, ['Clothing'])).toEqual({ ok: false, reason: 'INVALID' })
    expect(await checkPasswordReset(reset)).toMatchObject({ ok: true })
    expect(await hasPassword(OLD)).toBe(true)
  })

  it('saisie refusée sans consommer le lien : mêmes règles qu’à l’invitation', async () => {
    const token = await askToken()
    expect(await submit(token, 'court')).toEqual({ fieldErrors: { password: '8 caractères minimum.' } })
    expect(await submit(token, 'a'.repeat(73))).toEqual({ fieldErrors: { password: '72 caractères maximum.' } })
    expect(await submit(token, NEW, 'different-123')).toEqual({ fieldErrors: { confirm: 'Les deux mots de passe ne correspondent pas.' } })
    expect(db.tokens).toHaveLength(1)
  })

  it('page : formulaire si le lien est valable, sinon « Demander un nouveau lien » ; l’ouvrir ne le consomme pas', async () => {
    const token = await askToken()
    const render = async (t: string) => renderToStaticMarkup(await NewPasswordPage({ params: Promise.resolve({ token: t }) }))
    expect(await render(token)).toContain('name="confirm"')
    expect(await checkPasswordReset(token)).toMatchObject({ ok: true })

    const dead = await render('inexistant')
    expect(dead).toContain('Demander un nouveau lien')
    expect(dead).not.toContain('name="confirm"')
    db.tokens[0].expires = new Date(Date.now() - 1)
    expect(await render(token)).toContain('Lien expiré')
  })
})

describe('sessions', () => {
  const login = async (password: string) => {
    const u = await authorizePassword({ email: EMAIL, password })
    return u && (await jwtCallback({ token: { sub: u.id } as JWT, user: u }))
  }

  it('ancienne session fermée, ancien mot de passe refusé, nouvelle session valable', async () => {
    const before = await login(OLD)
    expect(await jwtCallback({ token: before! })).not.toBeNull()

    await expect(submit(await askToken())).rejects.toThrow('NEXT_REDIRECT')
    expect(await jwtCallback({ token: before! })).toBeNull()
    expect(await login(OLD)).toBeNull()

    const after = await login(NEW)
    expect(await jwtCallback({ token: after! })).toEqual(after)
  })

  it('demander un lien ne ferme aucune session', async () => {
    const before = await login(OLD)
    await ask()
    expect(await jwtCallback({ token: before! })).toEqual(before)
  })
})

it('aucun jeton, email ni mot de passe dans les journaux', async () => {
  const token = await askToken()
  await submit(token, 'court')
  await expect(submit(token)).rejects.toThrow('NEXT_REDIRECT')
  await flush()
  await submit(token)
  h.rateLimit.mockResolvedValue(false)
  await ask()
  const logs = allLogs()
  expect(h.log.info).toHaveBeenCalled()
  for (const secret of [token, hashInvitationToken(token), EMAIL, NEW, OLD]) expect(logs).not.toContain(secret)
})
