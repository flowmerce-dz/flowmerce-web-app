// lib/services/product-issues.ts — Flowmerce
//
// Problèmes collectifs sur un produit, pour l'ajustement du score de fraude :
// un retour expliqué par un problème que d'autres clients ont signalé sur le
// même produit ne doit pas pénaliser le client.
//
// Logique reprise de la branche develop, adaptée aux données de main :
//   • le produit est identifié par son nom normalisé (productKey de
//     lib/services/product-returns, la clé de la page « Analyse produits ») ;
//   • le motif est le motif principal, lu là où main le stocke
//     (extractReturnReason : mlInput.Return_Reason, puis la description).
//     develop raisonne sur la sous-raison, que main ne collecte pas : le
//     regroupement est donc plus large (« Mauvaise taille » plutôt que
//     « Trop petit »).
//
// Flowmerce ne connaît pas les ventes : toutes les proportions sont exprimées
// PARMI LES RETOURS du produit. Le « client » est rapproché par e-mail ou
// téléphone : plusieurs retours d'une même personne ne font jamais plusieurs
// clients signalant le même problème.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { findClaimIdsByPhone } from '@/lib/customer-lookup'
import { phoneIdentity } from '@/lib/phone'
import type { ReturnReason } from '@/lib/constants'
import { extractReturnReason, productKey } from '@/lib/services/product-returns'

// ─────────────────────────────────────────────────────────────
// Identité client
// ─────────────────────────────────────────────────────────────

/**
 * Identifiants d'un client final : e-mail et téléphone, normalisés. Les deux
 * comptent : le dossier anti-fraude rapproche un client par l'un OU l'autre,
 * et la détection doit l'identifier au moins aussi largement — sinon un même
 * client, avec deux e-mails et un téléphone, passerait pour deux clients.
 */
export function customerIdentities(email?: string | null, phone?: string | null): string[] {
  const ids: string[] = []
  const e = email?.trim().toLowerCase()
  if (e) ids.push(`email:${e}`)
  const p = phoneIdentity(phone)
  if (p) ids.push(`phone:${p}`)
  return ids
}

/**
 * Regroupe en un même client les retours qui partagent un e-mail ou un
 * téléphone, de proche en proche (union-find) : A et B partagent un téléphone,
 * B et C un e-mail → A, B et C sont un seul client. Un retour sans identité
 * reste un client à part, jamais fusionné avec un autre inconnu.
 */
export function resolveCustomers(returns: readonly Pick<ProductReturn, 'claimId' | 'identities'>[]) {
  const parent = new Map<string, string>()
  const add  = (x: string) => { if (!parent.has(x)) parent.set(x, x) }
  const find = (x: string): string => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    for (let cur = x; cur !== root;) {
      const next = parent.get(cur)!
      parent.set(cur, root)
      cur = next
    }
    return root
  }
  const union = (a: string, b: string) => {
    add(a); add(b)
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }

  for (const r of returns) {
    const node = `claim:${r.claimId}`
    add(node)
    for (const id of r.identities) union(node, id)
  }

  return {
    /** Client d'un retour. */
    ofClaim:    (claimId: string) => find(`claim:${claimId}`),
    /** Client portant cet identifiant, s'il apparaît parmi les retours. */
    ofIdentity: (id: string) => (parent.has(id) ? find(id) : null),
  }
}

// ─────────────────────────────────────────────────────────────
// Règle de détection
// ─────────────────────────────────────────────────────────────

// Un problème collectif est retenu quand un même motif lié au produit est
// signalé par au moins `minDistinctCustomers` clients DIFFÉRENTS et représente
// au moins `minShare` des retours du produit. Les deux conditions sont
// nécessaires : le nombre de clients écarte le hasard sur un petit volume, la
// part écarte le bruit de fond sur un produit très retourné.
export const PRODUCT_ISSUE_RULE = {
  minDistinctCustomers: 3,
  minShare:             0.3,
  high: { minDistinctCustomers: 5, minShare: 0.5 },
} as const

export type IssueConfidence = 'high' | 'medium'

// Part de la contribution « nombre de retours » retirée au score de fraude
// pour chaque retour expliqué : neutralisée en confiance haute, réduite de
// moitié en confiance moyenne.
export const CONFIDENCE_DISCOUNT: Record<IssueConfidence, number> = {
  high:   1,
  medium: 0.5,
}

// Motifs qui décrivent un problème du produit (ou de sa livraison). Sur
// develop, toutes les sous-raisons le sont sauf celles de « Changement
// d'avis » : c'est la décision du client, pas un défaut du produit.
export const PRODUCT_RELATED_REASONS: Record<ReturnReason, boolean> = {
  'Produit défectueux':          true,
  'Produit contrefait':          true,
  'Produit endommagé livraison': true,
  "Changement d'avis":           false,
  'Panne après utilisation':     true,
  'Mauvaise taille':             true,
  'Allergie/Réaction':           true,
  'Ne correspond pas':           true,
  'Erreur de commande vendeur':  true,
  'Pièces manquantes':           true,
}

export interface ProductReturn {
  claimId:    string
  productKey: string | null
  reason:     ReturnReason | null
  /** customerIdentities(email, phone) du client. */
  identities: string[]
  /** Statut de la réclamation — lu seulement si `evidenceStatuses` est fourni. */
  status?:    string
}

export interface ProductIssue {
  productKey:        string
  reason:            ReturnReason
  returns:           number
  distinctCustomers: number
  productReturns:    number
  share:             number
  confidence:        IssueConfidence
}

function groupBy<T>(items: readonly T[], key: (item: T) => string | null): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    if (k === null) continue
    const list = map.get(k)
    if (list) list.push(item)
    else map.set(k, [item])
  }
  return map
}

export interface DetectOptions {
  /**
   * Identifiants d'un client à écarter de la preuve, avec tout ce qui lui est
   * rattaché par e-mail ou téléphone. Un client ne peut jamais contribuer au
   * problème collectif qui excuserait ses propres retours — ni sous son nom,
   * ni sous une identité liée.
   */
  excludeIdentities?: readonly string[]
  /**
   * Statuts admis comme preuve. Appliqué APRÈS le rapprochement des identités :
   * une réclamation non retenue comme preuve sert encore à relier deux
   * identités d'une même personne.
   */
  evidenceStatuses?: readonly string[]
}

/**
 * Problèmes collectifs parmi des retours. Les retours doivent appartenir à UN
 * SEUL vendeur : un produit n'a de sens que dans sa boutique.
 */
export function detectProductIssues(
  returns: readonly ProductReturn[],
  opts:    DetectOptions = {},
): ProductIssue[] {
  const customers = resolveCustomers(returns)
  const excluded  = new Set(
    (opts.excludeIdentities ?? [])
      .map(customers.ofIdentity)
      .filter((root): root is string => root !== null),
  )
  const statuses = opts.evidenceStatuses
  const evidence = returns.filter(r =>
    !excluded.has(customers.ofClaim(r.claimId))
    && (!statuses || (r.status !== undefined && statuses.includes(r.status))))

  const issues: ProductIssue[] = []

  for (const [key, productReturns] of groupBy(evidence, r => r.productKey)) {
    const total = productReturns.length

    for (const [reason, withReason] of groupBy(productReturns, r => r.reason)) {
      if (!PRODUCT_RELATED_REASONS[reason as ReturnReason]) continue

      const distinctCustomers = new Set(withReason.map(r => customers.ofClaim(r.claimId))).size
      const share = withReason.length / total
      if (distinctCustomers < PRODUCT_ISSUE_RULE.minDistinctCustomers) continue
      if (share < PRODUCT_ISSUE_RULE.minShare) continue

      const high = PRODUCT_ISSUE_RULE.high
      issues.push({
        productKey:     key,
        reason:         reason as ReturnReason,
        returns:        withReason.length,
        distinctCustomers,
        productReturns: total,
        share,
        confidence:
          distinctCustomers >= high.minDistinctCustomers && share >= high.minShare
            ? 'high'
            : 'medium',
      })
    }
  }

  return issues.sort((a, b) => b.distinctCustomers - a.distinctCustomers || b.share - a.share)
}

// ─────────────────────────────────────────────────────────────
// Correction du score de fraude
// ─────────────────────────────────────────────────────────────

export interface ExplainedReturn {
  claimId:    string
  vendorId:   string
  productKey: string
  reason:     ReturnReason
  confidence: IssueConfidence
  discount:   number
}

export interface PastReturnsExplanation {
  /** Nombre de retours (pondéré par la confiance) à ne pas compter. */
  discount:  number
  explained: ExplainedReturn[]
}

export const NO_EXPLANATION: PastReturnsExplanation = { discount: 0, explained: [] }

export interface ExplainableClaim {
  id:            string
  vendorId:      string
  status:        string
  productName:   string | null
  mlInput:       unknown
  description:   string
  customerEmail: string | null
  customerPhone: string | null
}

// Seules les réclamations ACCEPTÉES par le marchand (APPROVED) prouvent un
// problème produit. Les autres statuts n'ont reçu aucune acceptation :
//   • PENDING     : la demande n'a été examinée par personne ;
//   • IN_PROGRESS : le marchand l'examine, il ne l'a pas encore acceptée
//                   (lib/claim-transitions.ts : IN_PROGRESS précède
//                   APPROVED ou REJECTED) ;
//   • REJECTED    : la demande a été jugée injustifiée.
// Sans ce filtre, des demandes fabriquées — jamais acceptées — suffiraient à
// faire baisser un score de fraude partagé entre toutes les boutiques.
export const EVIDENCE_STATUSES = ['APPROVED'] as const

const keyOf    = (c: ExplainableClaim) => productKey(c.productName)
const reasonOf = (c: ExplainableClaim) => extractReturnReason(c.mlInput, c.description)

/**
 * Partie pure : parmi les retours précédents du client, ceux qu'un problème
 * collectif sur le produit explique. `productClaims` contient les retours des
 * produits concernés, toutes boutiques confondues — la détection est faite
 * boutique par boutique.
 *
 * Garde-fous contre l'auto-disculpation :
 *   • la preuve ne retient que des réclamations acceptées par le marchand
 *     (EVIDENCE_STATUSES : APPROVED seulement, ni en attente ni en examen) ;
 *   • le client évalué en est retiré, avec toute identité qui lui est liée par
 *     e-mail ou téléphone : il ne peut pas fabriquer le problème qui l'excuse ;
 *   • un retour du client que le marchand a refusé n'est jamais excusé.
 */
export function explainReturns(
  customerClaims: readonly ExplainableClaim[],
  productClaims:  readonly ExplainableClaim[],
  requester:      { email?: string | null; phone?: string | null } = {},
): PastReturnsExplanation {
  // Toutes les identités connues du client évalué : celles de la demande, et
  // celles portées par ses réclamations passées (retrouvées par e-mail OU
  // téléphone, donc éventuellement sous une autre adresse).
  const excludeIdentities = [
    ...customerIdentities(requester.email, requester.phone),
    ...customerClaims.flatMap(c => customerIdentities(c.customerEmail, c.customerPhone)),
  ]

  const issues = new Map<string, ProductIssue>()
  for (const [vendorId, vendorClaims] of groupBy(productClaims, c => c.vendorId)) {
    const detected = detectProductIssues(
      vendorClaims.map(c => ({
        claimId:    c.id,
        productKey: keyOf(c),
        reason:     reasonOf(c),
        identities: customerIdentities(c.customerEmail, c.customerPhone),
        status:     c.status,
      })),
      { excludeIdentities, evidenceStatuses: EVIDENCE_STATUSES },
    )
    for (const issue of detected) {
      issues.set(`${vendorId}|${issue.productKey}|${issue.reason}`, issue)
    }
  }

  const explained: ExplainedReturn[] = []
  for (const c of customerClaims) {
    const key    = keyOf(c)
    const reason = reasonOf(c)
    if (!key || !reason) continue
    if (c.status === 'REJECTED') continue
    const issue = issues.get(`${c.vendorId}|${key}|${reason}`)
    if (!issue) continue
    explained.push({
      claimId:    c.id,
      vendorId:   c.vendorId,
      productKey: key,
      reason,
      confidence: issue.confidence,
      discount:   CONFIDENCE_DISCOUNT[issue.confidence],
    })
  }

  return {
    discount: explained.reduce((s, e) => s + e.discount, 0),
    explained,
  }
}

const EXPLAIN_SELECT = {
  id:            true,
  vendorId:      true,
  status:        true,
  productName:   true,
  mlInput:       true,
  description:   true,
  customerEmail: true,
  customerPhone: true,
} as const

/**
 * Retours précédents d'un client expliqués par un problème produit. Lecture
 * seule, toutes boutiques confondues — comme le dossier anti-fraude qu'elle
 * corrige. Rien de ce qui est lu ici n'est exposé à un autre vendeur : seul le
 * nombre de retours neutralisés sort de ce module.
 */
export async function explainCustomerPastReturns(
  email: string | null,
  phone: string | null,
): Promise<PastReturnsExplanation> {
  const identity: Prisma.ClaimWhereInput[] = []
  if (email) identity.push({ customerEmail: email })
  const phoneClaimIds = phone ? await findClaimIdsByPhone(phone) : []
  if (phoneClaimIds.length > 0) identity.push({ id: { in: phoneClaimIds } })
  if (identity.length === 0) return NO_EXPLANATION

  const customerClaims = await prisma.claim.findMany({
    where:  { OR: identity, policyRejected: false },
    select: EXPLAIN_SELECT,
  })

  // Produits concernés : ceux des retours dont le motif est lié au produit.
  // main n'a pas de colonne de clé produit : on relit par nom (insensible à la
  // casse) et la comparaison exacte se fait sur la clé normalisée.
  const products = new Map<string, { vendorId: string; productName: string }>()
  for (const c of customerClaims) {
    const key    = keyOf(c)
    const reason = reasonOf(c)
    if (!key || !reason || !PRODUCT_RELATED_REASONS[reason] || c.status === 'REJECTED') continue
    const name = c.productName!.trim()
    products.set(`${c.vendorId}|${name.toLowerCase()}`, { vendorId: c.vendorId, productName: name })
  }
  if (products.size === 0) return NO_EXPLANATION

  // Toutes les réclamations des produits, quel que soit leur statut : celles
  // qui ne comptent pas comme preuve servent encore à relier les identités.
  // Le tri preuve / non-preuve est fait dans explainReturns.
  const productClaims = await prisma.claim.findMany({
    where: {
      OR: [...products.values()].map(({ vendorId, productName }) => ({
        vendorId,
        productName: { equals: productName, mode: 'insensitive' as const },
      })),
    },
    select: EXPLAIN_SELECT,
  })

  return explainReturns(customerClaims, productClaims, { email, phone })
}
