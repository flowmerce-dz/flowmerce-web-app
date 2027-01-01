// Service de la page d'autorisation /connect/authorize (spec §7.B) :
// preuve d'identité, création de compte, liaison partenaire ↔ vendeur et
// émission du code d'autorisation à usage unique.
//
// Comptes ADMIN exclus partout : jamais liés ni créés.

import type { Session } from 'next-auth'
import type { PartnerApp, PartnerConnectRequest } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'
import { findUsableConnectRequest } from './connect-requests'
import { generateToken, hashToken } from './crypto'
import { recordAudit } from './audit'
import { isPublicPlatform, parseStoreId, storeReturnUrl, type StoreAddress } from './public-platform'
import { hasAcceptedTerms, recordTermsAcceptance } from '@/lib/services/vendor-terms'
import { TERMS_VERSION } from '@/lib/terms'

export const AUTH_CODE_TTL_MS = 60_000
const AUTHORIZE_RATE_MAX = 20
const AUTHORIZE_RATE_WINDOW_MS = 600_000

type UsableRequest = PartnerConnectRequest & { partnerApp: PartnerApp }

/**
 * Données de la demande transmises à la page. Volontairement réduites : ni
 * condensats (jeton, code e-mail), ni redirect_uri, ni state, ni challenge.
 */
export type AuthorizeRequest = {
  id:               string
  email:            string
  name:             string
  phone:            string
  shopName:         string
  externalVendorId: string
  /** Plateforme publique seulement : adresse de la boutique qui recevra l'accès. */
  storeAddress?:    string
  expiresAt:        Date
  partnerApp: { id: string; name: string; logoUrl: string | null; website: string | null }
}

/**
 * Boutique de la plateforme déjà reliée (lien ACTIVE) au compte : la même que celle
 * de la demande (`same`), une autre (`other` : l'autorisation sera refusée) ou aucune.
 */
export type LinkedStore = 'none' | 'same' | 'other'

// `termsRequired` : la version actuelle des conditions d'utilisation est à accepter.
export type AuthorizeView =
  | { kind: 'invalid' }
  | { kind: 'link-session'; request: AuthorizeRequest; sessionEmail: string; linked: LinkedStore; termsRequired: boolean }
  | { kind: 'session-not-linkable'; request: AuthorizeRequest; reason: 'admin' | 'no-vendor' | 'partner-session' }
  | { kind: 'login-required'; request: AuthorizeRequest }
  | { kind: 'email-code'; request: AuthorizeRequest; codeSent: boolean; verified: boolean; linked: LinkedStore; termsRequired: boolean }
  // Aucun compte : la possession de l'adresse déclarée doit être prouvée par
  // code avant la création (sinon une plateforme pourrait réserver le compte
  // d'une adresse qui n'est pas la sienne).
  | { kind: 'create-account'; request: AuthorizeRequest; codeSent: boolean; verified: boolean; termsRequired: true }

export type AuthorizeResult =
  | { ok: true; redirectTo: string }
  | { ok: false; code: 'invalid_request' | 'identity_required' | 'admin_account' | 'external_vendor_already_linked' | 'vendor_already_linked' | 'rate_limited' | 'terms_required' }

export type DenyResult = { ok: true; redirectTo: string } | { ok: false; code: 'invalid_request' }

// ── Comptes ───────────────────────────────────────────────────────────────────

export type AccountSummary = {
  id:          string
  email:       string
  role:        string
  hasPassword: boolean
  vendorId:    string | null
}

const ACCOUNT_SELECT = {
  id: true, email: true, password: true, role: true, vendor: { select: { id: true } },
} as const

type AccountRow = { id: string; email: string; password: string | null; role: string; vendor: { id: string } | null }

function toSummary(u: AccountRow): AccountSummary {
  return { id: u.id, email: u.email, role: u.role, hasPassword: u.password !== null, vendorId: u.vendor?.id ?? null }
}

/**
 * Compte(s) de l'e-mail déclaré. `ambiguous` : plusieurs comptes ne différant
 * que par la casse — on n'en choisit jamais un, une preuve (connexion) est exigée.
 */
export type DeclaredAccount =
  | { kind: 'none' }
  | { kind: 'one'; account: AccountSummary }
  | { kind: 'ambiguous' }

/** Filtre e-mail insensible à la casse (l'inscription conserve la casse saisie). */
function emailInsensitive(email: string) {
  return { equals: email, mode: 'insensitive' as const }
}

export async function findDeclaredAccount(email: string): Promise<DeclaredAccount> {
  const users = await prisma.user.findMany({
    where:  { email: emailInsensitive(email) },
    select: ACCOUNT_SELECT,
    take:   2,
  })
  if (users.length === 0) return { kind: 'none' }
  if (users.length > 1) return { kind: 'ambiguous' }
  return { kind: 'one', account: toSummary(users[0]) }
}

/** Compte de la session, relu en base (on ne se fie pas à session.user.vendorId). */
async function findSessionAccount(session: Session): Promise<AccountSummary | null> {
  const u = await prisma.user.findUnique({ where: { id: session.user.id }, select: ACCOUNT_SELECT })
  return u ? toSummary(u) : null
}

/** Seuls les comptes vendeurs sans mot de passe prouvent leur identité par code e-mail. */
export function isEmailCodeAccount(a: AccountSummary): boolean {
  return !a.hasPassword && a.role !== 'ADMIN'
}

async function linkedStore(request: UsableRequest, vendorId: string | null): Promise<LinkedStore> {
  if (!vendorId) return 'none'
  const link = await prisma.partnerLink.findFirst({
    where:  { partnerAppId: request.partnerAppId, vendorId, status: 'ACTIVE' },
    select: { externalVendorId: true },
  })
  if (!link) return 'none'
  return link.externalVendorId === request.externalVendorId ? 'same' : 'other'
}

/**
 * Session ouverte par le ticket d'une AUTRE plateforme : le partenaire reçoit
 * l'URL du ticket et peut ouvrir /connect/entree lui-même, la session peut
 * donc être détenue par lui et non par le vendeur. Elle ne prouve pas
 * l'identité pour une autre plateforme. Même plateforme : ré-autorisation admise.
 */
function isForeignPartnerSession(session: Session, partnerAppId: string): boolean {
  return session.user.authMethod === 'partner' && session.user.partnerAppId !== partnerAppId
}

/**
 * Boutique d'une plateforme publique ; null pour les autres. Une adresse illisible est
 * une erreur (elle est contrôlée à la création de la demande) : sans adresse à montrer
 * au vendeur, rien ne doit pouvoir être autorisé.
 */
function publicStore(r: UsableRequest): StoreAddress | null {
  if (!isPublicPlatform(r.partnerApp.redirectUris)) return null
  const store = parseStoreId(r.externalVendorId)
  if (!store) throw new Error('unreadable store address')
  return store
}

function toViewRequest(r: UsableRequest): AuthorizeRequest {
  const store = publicStore(r)
  return {
    id:               r.id,
    email:            r.email,
    name:             r.name,
    phone:            r.phone,
    shopName:         r.shopName,
    externalVendorId: r.externalVendorId,
    ...(store && { storeAddress: store.storeUrl }),
    expiresAt:        r.expiresAt,
    partnerApp: {
      id:      r.partnerApp.id,
      name:    r.partnerApp.name,
      logoUrl: r.partnerApp.logoUrl,
      website: r.partnerApp.website,
    },
  }
}

/** Un code non expiré a été envoyé pour cette demande. */
function hasPendingEmailCode(r: UsableRequest): boolean {
  return r.emailCodeHash !== null
    && r.emailCodeExpiresAt !== null
    && r.emailCodeExpiresAt.getTime() > Date.now()
}

/** Possession de l'adresse déclarée prouvée par code, sans compte rattaché. */
function isNewAccountEmailVerified(r: UsableRequest): boolean {
  return r.emailVerifiedAt !== null
}

function withParams(base: string, params: Record<string, string>): string {
  const url = new URL(base)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return url.toString()
}

/** Retour à la plateforme ; publique : par la page relais, vers la seule adresse montrée au vendeur. */
function returnUrl(r: UsableRequest, store: StoreAddress | null, params: Record<string, string>): string {
  return store ? storeReturnUrl(r.redirectUri, store.origin, params) : withParams(r.redirectUri, params)
}

// ── Vue (lecture seule) ───────────────────────────────────────────────────────

export async function getAuthorizeView(rawToken: string, session: Session | null): Promise<AuthorizeView> {
  const request = await findUsableConnectRequest(rawToken)
  if (!request) return { kind: 'invalid' }
  const view = toViewRequest(request)

  if (session) {
    if (isForeignPartnerSession(session, request.partnerAppId)) {
      return { kind: 'session-not-linkable', request: view, reason: 'partner-session' }
    }
    const account = await findSessionAccount(session)
    if (account?.role === 'ADMIN') return { kind: 'session-not-linkable', request: view, reason: 'admin' }
    if (!account?.vendorId) return { kind: 'session-not-linkable', request: view, reason: 'no-vendor' }
    return {
      kind:         'link-session',
      request:      view,
      sessionEmail: account.email,
      linked:       await linkedStore(request, account.vendorId),
      termsRequired: !(await hasAcceptedTerms(account.vendorId)),
    }
  }

  const declared = await findDeclaredAccount(request.email)
  if (declared.kind === 'none') {
    return {
      kind:     'create-account',
      request:  view,
      codeSent: hasPendingEmailCode(request),
      verified: isNewAccountEmailVerified(request),
      termsRequired: true,
    }
  }
  // Plusieurs comptes (variantes de casse) : seule la connexion peut trancher.
  if (declared.kind === 'ambiguous') return { kind: 'login-required', request: view }
  const account = declared.account
  if (account.hasPassword) return { kind: 'login-required', request: view }

  return {
    kind:     'email-code',
    request:  view,
    codeSent: hasPendingEmailCode(request),
    verified: request.emailVerifiedUserId === account.id,
    linked:   await linkedStore(request, account.vendorId),
    termsRequired: account.vendorId !== null && !(await hasAcceptedTerms(account.vendorId)),
  }
}

// ── Autorisation ──────────────────────────────────────────────────────────────

type Identity =
  | { kind: 'existing'; userId: string; vendorId: string; mode: 'session' | 'email' }
  | { kind: 'create' }

type IdentityError = { error: 'identity_required' | 'admin_account' }

async function resolveIdentity(request: UsableRequest, session: Session | null): Promise<Identity | IdentityError> {
  if (session) {
    if (isForeignPartnerSession(session, request.partnerAppId)) return { error: 'identity_required' }
    const account = await findSessionAccount(session)
    if (!account) return { error: 'identity_required' }
    if (account.role === 'ADMIN') return { error: 'admin_account' }
    if (!account.vendorId) return { error: 'identity_required' }
    return { kind: 'existing', userId: account.id, vendorId: account.vendorId, mode: 'session' }
  }

  const declared = await findDeclaredAccount(request.email)
  // Création : jamais sans preuve de possession de l'adresse déclarée.
  if (declared.kind === 'none') {
    return isNewAccountEmailVerified(request) ? { kind: 'create' } : { error: 'identity_required' }
  }
  if (declared.kind === 'ambiguous') return { error: 'identity_required' }
  const account = declared.account
  // Un compte avec mot de passe ne prouve son identité que par la connexion.
  if (account.hasPassword) return { error: 'identity_required' }
  if (account.role === 'ADMIN') return { error: 'admin_account' }
  if (request.emailVerifiedUserId !== account.id) return { error: 'identity_required' }
  if (!account.vendorId) return { error: 'identity_required' }
  return { kind: 'existing', userId: account.id, vendorId: account.vendorId, mode: 'email' }
}

/** Levée dans la transaction pour l'annuler (consommation comprise). */
class AuthorizationAbort extends Error {
  constructor(readonly code: 'invalid_request' | 'identity_required' | 'external_vendor_already_linked' | 'vendor_already_linked') {
    super(code)
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002'
}

/**
 * `acceptedTerms` : version des conditions dont la case a été cochée. Exigée à la
 * création du compte et tant que le marchand n'a pas accepté la version actuelle.
 * Sans elle, la demande n'est pas consommée.
 */
export async function authorizeConnectRequest(
  rawToken: string,
  session: Session | null,
  ip: string | null,
  acceptedTerms: string | null = null,
): Promise<AuthorizeResult> {
  const request = await findUsableConnectRequest(rawToken)
  if (!request) return { ok: false, code: 'invalid_request' }
  const store = publicStore(request)

  if (!(await checkRateLimit(`partners:authorize:${request.id}`, AUTHORIZE_RATE_MAX, AUTHORIZE_RATE_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }

  const identity = await resolveIdentity(request, session)
  if ('error' in identity) return { ok: false, code: identity.error }

  const termsRequired = identity.kind === 'create' || !(await hasAcceptedTerms(identity.vendorId))
  if (termsRequired && acceptedTerms !== TERMS_VERSION) return { ok: false, code: 'terms_required' }

  const now = new Date()
  let outcome: { code: string; linkId: string; userId: string; vendorId: string; created: boolean }
  try {
    outcome = await prisma.$transaction(async (tx) => {
      // 1. Consommation conditionnelle : une seule autorisation par demande.
      const consumed = await tx.partnerConnectRequest.updateMany({
        where: { id: request.id, usedAt: null, expiresAt: { gt: now } },
        data:  { usedAt: now },
      })
      if (consumed.count !== 1) throw new AuthorizationAbort('invalid_request')

      // 2. Création du compte si aucun n'existe.
      let userId: string
      let vendorId: string
      let created = false
      if (identity.kind === 'create') {
        // Re-vérification dans la transaction : un compte de même e-mail (toute
        // casse) apparu entre-temps doit prouver son identité. L'unicité exacte
        // reste garantie par la contrainte (P2002 ci-dessous).
        const existing = await tx.user.findFirst({
          where:  { email: emailInsensitive(request.email) },
          select: { id: true },
        })
        if (existing) throw new AuthorizationAbort('identity_required')

        let user: { id: string; vendor: { id: string } | null }
        try {
          user = await tx.user.create({
            data: {
              email:                  request.email,
              name:                   request.name,
              password:               null,
              role:                   'VENDOR',
              createdViaPartnerAppId: request.partnerAppId,
              vendor: {
                create: {
                  companyName:      request.shopName,
                  phone:            request.phone,
                  address:          null,
                  status:           'PENDING',
                  vendorCategories: [],
                },
              },
            },
            select: { id: true, vendor: { select: { id: true } } },
          })
        } catch (err) {
          // Un compte est apparu entre-temps : il doit prouver son identité.
          if (isUniqueViolation(err)) throw new AuthorizationAbort('identity_required')
          throw err
        }
        if (!user.vendor) throw new Error('vendor not created')
        userId = user.id
        vendorId = user.vendor.id
        created = true
      } else {
        userId = identity.userId
        vendorId = identity.vendorId
      }
      if (termsRequired) await recordTermsAcceptance(vendorId, tx)

      // 3. Liaison : external_vendor_id actif ailleurs → refus ; révoqué ou jamais activé → supprimé.
      const byExternal = await tx.partnerLink.findUnique({
        where: {
          partnerAppId_externalVendorId: {
            partnerAppId:     request.partnerAppId,
            externalVendorId: request.externalVendorId,
          },
        },
      })
      if (byExternal && byExternal.vendorId !== vendorId) {
        // Codes d'abord, lien ensuite : même ordre de verrous que l'échange du code
        // (sinon, interblocage : la suppression du lien emporte ses codes). Annulé si le lien est actif.
        await tx.partnerAuthCode.deleteMany({ where: { linkId: byExternal.id } })
        // Condition dans la suppression : un échange simultané a pu l'activer depuis la lecture.
        const removed = await tx.partnerLink.deleteMany({ where: { id: byExternal.id, status: { not: 'ACTIVE' } } })
        if (removed.count !== 1) throw new AuthorizationAbort('external_vendor_already_linked')
      }

      // Lien (partenaire, vendeur) retrouvé ou créé. L'autorisation n'active rien :
      // c'est l'échange du code (token-exchange.ts) qui rend le lien ACTIVE, donc un
      // consentement dont le code n'est jamais échangé ne laisse aucun accès.
      //   · nouveau lien : REVOKED sans revokedAt, c'est-à-dire « jamais activé »
      //     (PartnerLinkStatus n'a pas de PENDING, l'ajouter demande une migration) ;
      //   · lien révoqué : reste révoqué jusqu'à l'échange ;
      //   · lien ACTIVE (ré-autorisation) : inchangé, il garde sa clé jusqu'à
      //     l'échange. Le suspendre aussi couperait l'app Shopify pendant sa
      //     reconnexion : à revoir quand elle saura attendre.
      // createMany + skipDuplicates (ON CONFLICT DO NOTHING) et non upsert : avec un
      // `update` vide, Prisma lit puis insère, et deux demandes simultanées échouent (P2002).
      await tx.partnerLink.createMany({
        data: [{
          partnerAppId:     request.partnerAppId,
          vendorId,
          externalVendorId: request.externalVendorId,
          status:           'REVOKED',
          linkedAt:         now,
          lastAuthorizedAt: now,
        }],
        skipDuplicates: true,
      })
      const link = await tx.partnerLink.findUnique({
        where:  { partnerAppId_vendorId: { partnerAppId: request.partnerAppId, vendorId } },
        select: { id: true },
      })
      // Un autre vendeur vient de demander cette même boutique : tout est annulé, à réessayer.
      if (!link) throw new Error('partner link conflict')

      // Une seule boutique de la plateforme par vendeur : un lien ACTIVE vers une
      // autre boutique n'est jamais écrasé. Condition dans l'écriture et non dans une
      // lecture : un échange simultané qui vient d'activer l'autre boutique est vu.
      const claimed = await tx.partnerLink.updateMany({
        where: {
          id: link.id,
          OR: [{ externalVendorId: request.externalVendorId }, { status: { not: 'ACTIVE' } }],
        },
        data: { externalVendorId: request.externalVendorId, lastAuthorizedAt: now },
      })
      if (claimed.count !== 1) throw new AuthorizationAbort('vendor_already_linked')

      // 4. Code d'autorisation à usage unique, stocké haché.
      const code = generateToken('fma')
      await tx.partnerAuthCode.create({
        data: {
          codeHash:         hashToken(code),
          connectRequestId: request.id,
          linkId:           link.id,
          expiresAt:        new Date(now.getTime() + AUTH_CODE_TTL_MS),
        },
      })

      return { code, linkId: link.id, userId, vendorId, created }
    })
  } catch (err) {
    if (err instanceof AuthorizationAbort) return { ok: false, code: err.code }
    throw err
  }

  if (outcome.created) {
    await recordAudit({
      action:       'ACCOUNT_CREATED',
      actorType:    'SYSTEM',
      vendorId:     outcome.vendorId,
      partnerAppId: request.partnerAppId,
      ip,
      metadata:     { requestId: request.id },
    })
  }
  await recordAudit({
    action:       'AUTHORIZED',
    actorType:    'VENDOR',
    actorId:      outcome.userId,
    vendorId:     outcome.vendorId,
    linkId:       outcome.linkId,
    partnerAppId: request.partnerAppId,
    ip,
    metadata:     {
      requestId: request.id,
      mode:      identity.kind === 'create' ? 'created' : identity.mode,
    },
  })

  return { ok: true, redirectTo: returnUrl(request, store, { code: outcome.code, state: request.state }) }
}

// ── Refus ─────────────────────────────────────────────────────────────────────

/**
 * Refus du vendeur : consomme la demande et renvoie vers le partenaire avec
 * `error=access_denied`. Limite de débit atteinte → `invalid_request` (le
 * refus n'a pas de code d'erreur dédié).
 */
export async function denyConnectRequest(
  rawToken: string,
  ip: string | null,
  session: Session | null = null,
): Promise<DenyResult> {
  const request = await findUsableConnectRequest(rawToken)
  if (!request) return { ok: false, code: 'invalid_request' }
  const store = publicStore(request)

  if (!(await checkRateLimit(`partners:authorize:${request.id}`, AUTHORIZE_RATE_MAX, AUTHORIZE_RATE_WINDOW_MS))) {
    return { ok: false, code: 'invalid_request' }
  }

  const now = new Date()
  const consumed = await prisma.partnerConnectRequest.updateMany({
    where: { id: request.id, usedAt: null, expiresAt: { gt: now } },
    data:  { usedAt: now },
  })
  if (consumed.count !== 1) return { ok: false, code: 'invalid_request' }

  await recordAudit({
    action:       'DENIED',
    actorType:    'VENDOR',
    actorId:      session?.user.id,
    partnerAppId: request.partnerAppId,
    ip,
    metadata:     { requestId: request.id },
  })

  return { ok: true, redirectTo: returnUrl(request, store, { error: 'access_denied', state: request.state }) }
}
