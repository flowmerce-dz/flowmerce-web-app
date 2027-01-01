// lib/services/refusal-report.ts — Flowmerce
//
// Signalement d'un refus de livraison : validation, contrôle de la commande,
// quota, enregistrement. Unique implémentation, partagée par
//   • POST /api/fraud/report-refusal (clé API du vendeur ou de sa plateforme) ;
//   • la page /dashboard/refusals (session du vendeur).
//
// L'appelant identifie le vendeur et choisit ses messages ; les règles sont ici.
// Le résultat contient le score et le nombre de boutiques : la page ne les
// transmet jamais au navigateur.

import { prisma }           from '@/lib/prisma'
import { reportRefusal, type ReportRefusalResult } from '@/lib/fraud-score'
import { phoneIdentity }    from '@/lib/phone'
import { isPublicPlatform } from '@/lib/partners/public-platform'
import { checkRateLimit }   from '@/lib/rate-limit'
import { log }              from '@/lib/logger'
import { findRecentRefusals, type RecentRefusal } from '@/lib/services/refusal-list'
import type { parseRefusalReason } from '@/lib/refusal-rules'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Quota des nouveaux signalements, par vendeur. Dimensionné pour couvrir
// largement les refus réels d'une boutique sur 24 h tout en rendant coûteuse
// la fabrication en masse.
const MAX_REPORTS         = 30
const MAX_REPORTS_PUBLIC  = 100
const MAX_REPORTS_PARTNER = 200
const REPORTS_WINDOW      = 24 * 60 * 60 * 1000

/** Longueur d'un numéro de commande, comme POST /api/return-sessions. */
export const MAX_ORDER_ID = 200

export interface RefusalSubmission {
  orderId?:        string
  /** En minuscules, sans espaces autour. */
  customerEmail?:  string
  customerPhone?:  string
  /** `null` : non précisé, sans effet sur le score et jamais partagé. */
  reason:          ReturnType<typeof parseRefusalReason>
  /** Le colis est arrivé au stop desk ou revenu (revenu, pour UNREACHABLE). */
  parcelConfirmed: boolean
  /** Accord du client pour le partage. */
  sharingConsent:  boolean
}

/** Qui signale. Sans plateforme : quota propre du vendeur, page et clés réunies. */
export interface RefusalReporter {
  vendorId:      string
  partnerAppId?: string | null
  partnerApp?:   { redirectUris: string[] } | null
}

export type InvalidRefusal =
  | 'ORDER_REQUIRED' | 'ORDER_TOO_LONG' | 'CONTACT_REQUIRED' | 'EMAIL_INVALID' | 'PARCEL_NOT_CONFIRMED'

export type RefusalRejection =
  | InvalidRefusal | 'EMAIL_MISMATCH' | 'PHONE_MISMATCH' | 'ALREADY_REPORTED' | 'QUOTA_EXCEEDED'

export type RefusalOutcome =
  | { ok: false; code: RefusalRejection }
  | { ok: true; verified: boolean; report: ReportRefusalResult }

/** Seulement avec `askSameParcel` : l'API ne le reçoit jamais. */
export type MaybeSameParcel = { ok: false; code: 'MAYBE_SAME_PARCEL'; recent: RecentRefusal[] }

/** Ce qui manque ou ne va pas dans la demande, dans un ordre stable. */
export function validateRefusal(input: RefusalSubmission): InvalidRefusal[] {
  const problems: InvalidRefusal[] = []
  if (!input.orderId) problems.push('ORDER_REQUIRED')
  else if (input.orderId.length > MAX_ORDER_ID) problems.push('ORDER_TOO_LONG')
  if (!input.customerEmail && !input.customerPhone) problems.push('CONTACT_REQUIRED')
  if (input.customerEmail && !EMAIL_RE.test(input.customerEmail)) problems.push('EMAIL_INVALID')
  if (input.reason && !input.parcelConfirmed) problems.push('PARCEL_NOT_CONFIRMED')
  return problems
}

/**
 * Enregistre le refus d'une commande. Par défaut, un rejeu est accepté et étend
 * le refus aux réclamations ouvertes depuis (`reportRefusal`). Avec
 * `keepExisting`, une commande déjà signalée est rendue `ALREADY_REPORTED`, sans
 * rien écrire. Avec `askSameParcel`, un téléphone que ce vendeur a signalé il y a
 * peu pour une autre commande est rendu `MAYBE_SAME_PARCEL`, sans rien écrire ni
 * consommer de quota : le vendeur doit confirmer qu'il s'agit d'un autre colis.
 */
export async function submitRefusal(
  reporter: RefusalReporter,
  input:    RefusalSubmission,
): Promise<RefusalOutcome>
export async function submitRefusal(
  reporter: RefusalReporter,
  input:    RefusalSubmission,
  options:  { keepExisting: boolean; askSameParcel: boolean },
): Promise<RefusalOutcome | MaybeSameParcel>
export async function submitRefusal(
  reporter: RefusalReporter,
  input:    RefusalSubmission,
  { keepExisting = false, askSameParcel = false }: { keepExisting?: boolean; askSameParcel?: boolean } = {},
): Promise<RefusalOutcome | MaybeSameParcel> {
  const { vendorId, partnerAppId, partnerApp } = reporter
  const { orderId, customerEmail, customerPhone, reason } = input

  const [problem] = validateRefusal(input)
  if (problem || !orderId) return { ok: false, code: problem ?? 'ORDER_REQUIRED' }

  // 1. Recherche d'une trace de la commande chez ce vendeur.
  //    Sa présence ne conditionne pas l'acceptation : elle qualifie le
  //    signalement (vérifié) et permet de contrôler l'identifiant client.
  //    Une commande peut porter plusieurs réclamations (une par produit du
  //    colis transporteur) : TOUTES sont lues, dans un ordre stable, et le
  //    refus s'applique à chacune.
  const [claims, returnSession] = await Promise.all([
    prisma.claim.findMany({
      where:   { vendorId, orderId },
      select:  { id: true, customerEmail: true, customerPhone: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.returnSession.findFirst({
      where: {
        orderId,
        OR: [
          { vendor: { vendorId } },  // ReturnSession.vendor → ApiKey → vendorId
          { merchantId: vendorId },  // session du portail public, sans clé API
        ],
      },
      select:  { id: true, customerEmail: true, customerPhone: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ])

  const claim = claims[0] ?? null

  // 2. Trace présente : l'identifiant fourni doit correspondre à celui de
  //    CHAQUE trace de la commande qui en porte un — toutes ses réclamations et
  //    sa session de retour (anti-fishing par email arbitraire).
  const traces = [...claims, ...(returnSession ? [returnSession] : [])]
  const emailMismatch = !!customerEmail && traces.some(
    (t) => !!t.customerEmail && t.customerEmail.toLowerCase() !== customerEmail,
  )
  const phoneMismatch = !!customerPhone && traces.some(
    (t) => !!t.customerPhone && phoneIdentity(t.customerPhone) !== phoneIdentity(customerPhone),
  )
  if (emailMismatch) return { ok: false, code: 'EMAIL_MISMATCH' }
  if (phoneMismatch) return { ok: false, code: 'PHONE_MISMATCH' }

  // 3. Quota par vendeur, pour toute commande pas encore signalée : une trace n'en
  //    dispense pas, le vendeur peut la créer lui-même. Un rejeu reste gratuit,
  //    sinon un client qui reclique brûlerait le quota du vendeur.
  const existing = await prisma.refusalReport.findUnique({
    where:  { vendorId_orderId: { vendorId, orderId } },
    select: { id: true },
  })
  if (existing && keepExisting) return { ok: false, code: 'ALREADY_REPORTED' }

  if (!existing && askSameParcel && customerPhone) {
    const recent = await findRecentRefusals(vendorId, customerPhone, orderId)
    if (recent.length > 0) return { ok: false, code: 'MAYBE_SAME_PARCEL', recent }
  }

  if (!existing) {
    const platformQuota = isPublicPlatform(partnerApp?.redirectUris) ? MAX_REPORTS_PUBLIC : MAX_REPORTS_PARTNER
    const allowed = await checkRateLimit(
      partnerAppId ? `refusal:${vendorId}:${partnerAppId}` : `refusal:${vendorId}`,
      partnerAppId ? platformQuota : MAX_REPORTS,
      REPORTS_WINDOW,
    )
    if (!allowed) {
      log.warn('report-refusal.quota_exceeded', { vendorId, orderId })
      return { ok: false, code: 'QUOTA_EXCEEDED' }
    }
  }

  // 4. Insertion, puis score vu par ce vendeur (idempotent sur vendorId+orderId)
  const report = await reportRefusal({
    vendorId,
    customerEmail: customerEmail ?? claim?.customerEmail ?? returnSession?.customerEmail ?? undefined,
    customerPhone: customerPhone ?? claim?.customerPhone ?? returnSession?.customerPhone ?? undefined,
    orderId,
    claimId:  claim?.id,
    claimIds: claims.map((c) => c.id),
    reasonCode:     reason ?? 'UNSPECIFIED',
    sharingConsent: reason !== null && input.sharingConsent,
  })
  // Deux envois simultanés de la même commande : l'autre a gagné.
  if (report.alreadyReported && keepExisting) return { ok: false, code: 'ALREADY_REPORTED' }

  return { ok: true, verified: traces.length > 0, report }
}
