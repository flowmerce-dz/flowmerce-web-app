// Historique des retours côté client final (/mes-retours).
//
// Le client final n'a pas de compte Flowmerce : il prouve qu'il possède le
// contact utilisé dans ses demandes de retour, puis consulte ses retours de
// TOUTES les boutiques pendant une session de 10 minutes.
//
//   · E-mail : code à 6 chiffres (10 min, 5 essais), stocké haché.
//   · WhatsApp : lien du bouton « Détails » de la notification de décision,
//     reçu sur le numéro du client. Il n'expire pas (révocable) et ne s'use
//     pas à l'ouverture — antivirus et aperçus de liens l'ouvrent parfois
//     d'eux-mêmes : un lien à usage unique serait déjà grillé pour le client.
//
// Sécurité :
//   · aucune réponse ne révèle si une adresse a des retours : même réponse,
//     même travail avant de répondre — recherche, création du code et envoi
//     ont lieu après la réponse. Aucun e-mail sans retour : Flowmerce ne sert
//     pas de relais ;
//   · codes et jetons ne sont stockés que hachés, et jamais journalisés ;
//   · un contact vérifié ne voit que les retours de CE contact (e-mail ou
//     numéro), jamais les deux fusionnés ;
//   · ni score de fraude, ni signalements, ni notes internes, ni IP, ni
//     auteurs des décisions, ni recommandation du modèle avant la décision
//     ne sortent d'ici. Le message de la boutique passe par
//     customerVisibleNote (lib/claim-customer-note.ts).

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { hashApiKey } from '@/lib/utils'
import { normalizeWhatsAppPhone } from '@/lib/whatsapp/client'
import { extractReturnReason } from '@/lib/services/product-returns'
import { customerVisibleNote } from '@/lib/claim-customer-note'

export const CUSTOMER_CODE_TTL_MS    = 600_000
export const CUSTOMER_SESSION_TTL_MS = 600_000
const CODE_MAX_ATTEMPTS = 5
const SEND_MAX          = 3
const SEND_WINDOW_MS    = 900_000
const SEND_IP_MAX       = 10
const VERIFY_MAX        = 10
const VERIFY_IP_MAX     = 30
const LINK_OPEN_IP_MAX  = 30
const HOUR_MS           = 3_600_000

export type CustomerContactType = 'email' | 'phone'
export type CustomerContact = { contactType: CustomerContactType; contact: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normalizeContactEmail(raw: string | null | undefined): string | null {
  const email = raw?.trim().toLowerCase() ?? ''
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null
}

// ── Jetons et codes ──────────────────────────────────────────────────────────
// Aléa : node:crypto. Empreinte : SHA-256, comme les clés API.
// fmh : lien WhatsApp « Détails » ; fmx : session de consultation.

function generateToken(prefix: 'fmh' | 'fmx'): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`
}

function hashToken(raw: string): string {
  return hashApiKey(raw)
}

/** Comparaison en temps constant ; longueurs différentes → false. */
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

/** Code à 6 chiffres envoyé par e-mail. */
function generateEmailCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0')
}

function contactHash(type: CustomerContactType, value: string): string {
  return hashToken(`${type}:${value}`)
}

function emailFilter(email: string) {
  return { equals: email, mode: 'insensitive' as const }
}

// ── Code par e-mail ──────────────────────────────────────────────────────────

export type CodeMail = { to: string; subject: string; text: string; html: string }

export type CodeDelivery = {
  /**
   * Planifie une tâche après la réponse (`after()` de next/server en
   * production). La tâche n'échoue jamais : ses erreurs sont journalisées.
   */
  defer: (task: () => Promise<void>) => void
  send:  (m: CodeMail) => Promise<void>
  texts: (code: string) => Omit<CodeMail, 'to'>
}

export type RequestCodeResult = { ok: true } | { ok: false; code: 'invalid_email' | 'rate_limited' }
export type VerifyCodeResult =
  | { ok: true; sessionToken: string }
  | { ok: false; code: 'invalid_code' | 'too_many_attempts' }

/**
 * Demande de code. La réponse ne dépend que du format de l'adresse et des
 * limites d'envoi, identiques pour toutes les adresses : savoir si l'adresse a
 * des retours, créer le code et l'envoyer se fait APRÈS la réponse
 * (`delivery.defer`). Un envoi en échec n'est donc jamais visible du client ;
 * il est journalisé sans adresse ni code.
 */
export async function requestCustomerCode(
  rawEmail: string,
  ip: string | null,
  delivery: CodeDelivery,
): Promise<RequestCodeResult> {
  const email = normalizeContactEmail(rawEmail)
  if (!email) return { ok: false, code: 'invalid_email' }
  const hash = contactHash('email', email)

  if (!(await checkRateLimit(`customer:code-send:${hash}`, SEND_MAX, SEND_WINDOW_MS))) {
    return { ok: false, code: 'rate_limited' }
  }
  if (ip && !(await checkRateLimit(`customer:code-send-ip:${ip}`, SEND_IP_MAX, HOUR_MS))) {
    return { ok: false, code: 'rate_limited' }
  }

  delivery.defer(() => issueCustomerCode(email, hash, delivery))
  return { ok: true }
}

/** Après la réponse : code créé et envoyé seulement si l'adresse a des retours. */
async function issueCustomerCode(email: string, hash: string, delivery: CodeDelivery): Promise<void> {
  let step: 'lookup' | 'send' = 'lookup'
  try {
    const claims = await prisma.claim.count({ where: { customerEmail: emailFilter(email) } })
    if (claims === 0) return

    // Un seul code actif par adresse : les précédents ne valent plus rien.
    await prisma.customerAccessCode.updateMany({
      where: { contactHash: hash, usedAt: null },
      data:  { usedAt: new Date() },
    })
    const code = generateEmailCode()
    await prisma.customerAccessCode.create({
      data: {
        contactHash: hash,
        codeHash:    hashToken(`${hash}:${code}`),
        expiresAt:   new Date(Date.now() + CUSTOMER_CODE_TTL_MS),
      },
    })

    step = 'send'
    await delivery.send({ to: email, ...delivery.texts(code) })
  } catch (err) {
    // Ni adresse, ni code, ni message d'erreur (le SMTP y cite le destinataire).
    log.error('customer_history.code_send_error', { step, err: err instanceof Error ? err.name : 'unknown' })
  }
}

export async function verifyCustomerCode(rawEmail: string, code: string, ip: string | null): Promise<VerifyCodeResult> {
  const email = normalizeContactEmail(rawEmail)
  if (!email || !/^\d{6}$/.test(code)) return { ok: false, code: 'invalid_code' }
  const hash = contactHash('email', email)

  if (!(await checkRateLimit(`customer:code-verify:${hash}`, VERIFY_MAX, HOUR_MS))) {
    return { ok: false, code: 'too_many_attempts' }
  }
  if (ip && !(await checkRateLimit(`customer:code-verify-ip:${ip}`, VERIFY_IP_MAX, HOUR_MS))) {
    return { ok: false, code: 'too_many_attempts' }
  }

  const pending = await prisma.customerAccessCode.findFirst({
    where:   { contactHash: hash, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  })
  if (!pending) return { ok: false, code: 'invalid_code' }

  // Réservation atomique d'un essai : au-delà de 5, plus aucun essai.
  const reserved = await prisma.customerAccessCode.updateMany({
    where: { id: pending.id, usedAt: null, attempts: { lt: CODE_MAX_ATTEMPTS } },
    data:  { attempts: { increment: 1 } },
  })
  if (reserved.count === 0) return { ok: false, code: 'too_many_attempts' }
  if (!safeEqual(hashToken(`${hash}:${code}`), pending.codeHash)) return { ok: false, code: 'invalid_code' }

  // Consommation conditionnelle : un code ne sert qu'une fois, même en parallèle.
  const consumed = await prisma.customerAccessCode.updateMany({
    where: { id: pending.id, usedAt: null },
    data:  { usedAt: new Date() },
  })
  if (consumed.count !== 1) return { ok: false, code: 'invalid_code' }

  return { ok: true, sessionToken: await createCustomerSession({ contactType: 'email', contact: email }) }
}

// ── Sessions ─────────────────────────────────────────────────────────────────

async function createCustomerSession(c: CustomerContact): Promise<string> {
  const token = generateToken('fmx')
  await prisma.customerSession.create({
    data: {
      tokenHash:   hashToken(token),
      contactType: c.contactType,
      contact:     c.contact,
      expiresAt:   new Date(Date.now() + CUSTOMER_SESSION_TTL_MS),
    },
  })
  return token
}

/** Session valable → contact et échéance ; expirée (supprimée au passage) ou inconnue → null. */
export async function readCustomerSession(
  rawToken: string | null | undefined,
): Promise<(CustomerContact & { expiresAt: Date }) | null> {
  if (!rawToken) return null
  const session = await prisma.customerSession.findUnique({ where: { tokenHash: hashToken(rawToken) } })
  if (!session) return null
  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.customerSession.deleteMany({ where: { id: session.id } })
    return null
  }
  if (session.contactType !== 'email' && session.contactType !== 'phone') return null
  return { contactType: session.contactType, contact: session.contact, expiresAt: session.expiresAt }
}

export async function endCustomerSession(rawToken: string | null | undefined): Promise<void> {
  if (!rawToken) return
  await prisma.customerSession.deleteMany({ where: { tokenHash: hashToken(rawToken) } })
}

// ── Liens WhatsApp ───────────────────────────────────────────────────────────

/** Lien du bouton « Détails » pour le numéro qui recevra le message. Null si le numéro est inutilisable. */
export async function createHistoryLink(rawPhone: string, claimId: string | null): Promise<string | null> {
  const phone = normalizeWhatsAppPhone(rawPhone)
  if (!phone) return null
  const token = generateToken('fmh')
  await prisma.customerHistoryLink.create({ data: { tokenHash: hashToken(token), phone, claimId } })
  return token
}

export type OpenLinkResult = { ok: true; sessionToken: string } | { ok: false; code: 'invalid_link' | 'rate_limited' }

const LINK_TOKEN_RE = /^fmh_[A-Za-z0-9_-]{43}$/

export async function openHistoryLink(rawToken: string, ip: string | null): Promise<OpenLinkResult> {
  if (ip && !(await checkRateLimit(`customer:link-open-ip:${ip}`, LINK_OPEN_IP_MAX, HOUR_MS))) {
    return { ok: false, code: 'rate_limited' }
  }
  if (!LINK_TOKEN_RE.test(rawToken)) return { ok: false, code: 'invalid_link' }

  const link = await prisma.customerHistoryLink.findUnique({ where: { tokenHash: hashToken(rawToken) } })
  if (!link || link.revokedAt) return { ok: false, code: 'invalid_link' }

  await prisma.customerHistoryLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date() } })
  return { ok: true, sessionToken: await createCustomerSession({ contactType: 'phone', contact: link.phone }) }
}

// ── Historique ───────────────────────────────────────────────────────────────

export type CustomerTimelineItem =
  | { at: string; kind: 'received' }
  | { at: string; kind: 'status'; status: string; decision: string | null }

export type CustomerClaim = {
  reference:   string
  shop:        string
  orderId:     string
  product:     string | null
  reason:      string | null
  status:      string
  decision:    string | null
  createdAt:   string
  shopMessage: string | null
  timeline:    CustomerTimelineItem[]
}

export type CustomerHistory = {
  summary: { total: number; shops: number; approved: number; rejected: number; open: number }
  claims:  CustomerClaim[]
}

/**
 * Variantes d'un numéro international, comparées aux numéros enregistrés
 * débarrassés de tout sauf les chiffres (« 0555 12 34 56 », « +213 555… »).
 */
function phoneDigitVariants(phone: string): string[] {
  const variants = new Set([phone, `00${phone}`])
  if (phone.startsWith('213') && phone.length === 12) {
    const national = phone.slice(3)
    variants.add(`0${national}`).add(`2130${national}`).add(`002130${national}`)
  }
  return [...variants]
}

async function claimIdsForPhone(phone: string): Promise<string[]> {
  const variants = phoneDigitVariants(phone)
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Claim"
    WHERE "customerPhone" IS NOT NULL
      AND regexp_replace("customerPhone", '[^0-9]', '', 'g') IN (${Prisma.join(variants)})
  `
  return rows.map((r) => r.id)
}

function isDecided(status: string): boolean {
  return status === 'APPROVED' || status === 'REJECTED'
}

export async function getCustomerHistory(c: CustomerContact): Promise<CustomerHistory> {
  const where: Prisma.ClaimWhereInput =
    c.contactType === 'email'
      ? { customerEmail: emailFilter(c.contact) }
      : { id: { in: await claimIdsForPhone(c.contact) } }

  const rows = await prisma.claim.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take:    200,
    select: {
      id: true, orderId: true, productName: true, status: true, aiDecision: true,
      createdAt: true, description: true, mlInput: true, prediction: true,
      vendor:         { select: { companyName: true } },
      decisionEvents: {
        orderBy: { createdAt: 'asc' },
        select:  { newStatus: true, newDecision: true, createdAt: true },
      },
    },
  })

  const claims: CustomerClaim[] = rows.map((r) => {
    const decided = isDecided(r.status)
    return {
      reference:   r.id.slice(-10).toUpperCase(),
      shop:        r.vendor.companyName,
      orderId:     r.orderId,
      product:     r.productName,
      reason:      extractReturnReason(r.mlInput, r.description),
      status:      r.status,
      // Recommandation du modèle non annoncée tant que rien n'est décidé.
      decision:    decided ? r.aiDecision : null,
      createdAt:   r.createdAt.toISOString(),
      // Jamais `prediction.override.note` : il peut s'agir d'une note interne.
      shopMessage: customerVisibleNote(r.prediction),
      timeline: [
        { at: r.createdAt.toISOString(), kind: 'received' as const },
        ...r.decisionEvents.map((e) => ({
          at:       e.createdAt.toISOString(),
          kind:     'status' as const,
          status:   e.newStatus,
          // Un passage « en cours » reporte la recommandation du modèle
          // (`newDecision: decision ?? claim.aiDecision`) : seule une
          // décision rendue est montrée.
          decision: isDecided(e.newStatus) ? e.newDecision : null,
        })),
      ],
    }
  })

  return {
    summary: {
      total:    claims.length,
      shops:    new Set(claims.map((x) => x.shop)).size,
      approved: claims.filter((x) => x.status === 'APPROVED').length,
      rejected: claims.filter((x) => x.status === 'REJECTED').length,
      open:     claims.filter((x) => x.status === 'PENDING' || x.status === 'IN_PROGRESS').length,
    },
    claims,
  }
}
