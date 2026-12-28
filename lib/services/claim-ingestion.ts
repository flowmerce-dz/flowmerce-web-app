// lib/services/claim-ingestion.ts — Flowmerce
//
// Service unifié de création de claims, en aval du canal unique de soumission
// (lib/services/return-submission → POST /api/v1/returns).
// Garantit que :
//   - La structure `prediction` JSONB est identique (14 champs canoniques).
//   - La déduplication se fait sur (vendorId, orderId, orderLineKey) : une
//     réclamation par commande, ou une par produit quand le colis du
//     transporteur et le SKU sont connus (voir `orderLineKeyFor`).
//   - L'auto-approve / auto-reject AI_AUTO s'applique dès qu'une décision IA
//     est disponible.
//
// Les validations spécifiques (rate limit, anti-HTML) restent dans les routes.

import { after } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { env } from '@/lib/env'
import { findOrCreateFraudRecord, recomputeNetworkSignals } from '@/lib/fraud-score'
import { computeCustomerFraudScore } from '@/lib/services/customer-fraud-score'
import { callMLPredict } from '@/lib/services/ml'
import { applyMLDecision, returnReasonOf } from '@/lib/services/claim-decision'
import { notifyCustomer, notifyVendorNewClaim, type NotificationPayload } from '@/lib/services/notification'
import { telegramNotifyVendorNewClaim } from '@/lib/telegram/notify'
import { extractReturnReason } from '@/lib/services/product-returns'
import { log } from '@/lib/logger'
import type { AIDecision } from '@/lib/constants'
import type { ClaimShipmentRecord } from '@/lib/delivery/claim-verification'

/**
 * Clé d'unicité de la réclamation dans sa commande (`Claim.orderLineKey`).
 * Vide sauf si le colis du transporteur ET le SKU du produit réclamé sont
 * connus : la commande accepte alors une réclamation par produit du colis.
 */
export function orderLineKeyFor(shipment: ClaimShipmentRecord | null | undefined): string {
  if (!shipment?.externalParcelId || !shipment.matchedProductSku) return ''
  return `zr:${shipment.externalParcelId}:${shipment.matchedProductSku}`
}

// ─────────────────────────────────────────────────────────────
// Structure canonique de `prediction` (14 champs de base, ordre fixe).
// Si le ML est appelé avec succès, son résultat brut (resolution, risk_flag,
// shipping_paid_by…) est mergé en plus à la racine.
// ─────────────────────────────────────────────────────────────
export interface CanonicalPrediction {
  shopName:        string
  customerId:      string | null
  orderTotal:      number | null
  customerAge:     number | null
  orderAddress:    string | null
  productPrice:    number | null
  shippingCost:    number | null
  customerPhone:   string | null
  paymentMethod:   string
  customerGender:  string
  customerWilaya:  string
  shippingMethod:  string
  productCategory: string | null
  productQuantity: number | null
}

function buildPrediction(input: {
  shopName:         string
  customerId?:      string | null
  orderTotal?:      number | null
  customerAge?:     number | null
  orderAddress?:    string | null
  productPrice?:    number | null
  shippingCost?:    number | null
  customerPhone?:   string | null
  paymentMethod?:   string | null
  customerGender?:  string | null
  customerWilaya?:  string | null
  shippingMethod?:  string | null
  productCategory?: string | null
  productQuantity?: number | null
}): CanonicalPrediction {
  return {
    shopName:        input.shopName,
    customerId:      input.customerId      ?? null,
    orderTotal:      input.orderTotal      ?? null,
    customerAge:     input.customerAge     ?? null,
    orderAddress:    input.orderAddress    ?? null,
    productPrice:    input.productPrice    ?? null,
    shippingCost:    input.shippingCost    ?? null,
    customerPhone:   input.customerPhone   ?? null,
    paymentMethod:   input.paymentMethod   ?? 'Unknown',
    customerGender:  input.customerGender  ?? 'Unknown',
    customerWilaya:  input.customerWilaya  ?? 'Unknown',
    shippingMethod:  input.shippingMethod  ?? 'Standard',
    productCategory: input.productCategory ?? null,
    productQuantity: input.productQuantity ?? null,
  }
}

// ─────────────────────────────────────────────────────────────
// Input du service
// ─────────────────────────────────────────────────────────────
export interface IngestClaimInput {
  vendor: {
    id:          string
    companyName: string
  }
  apiKeyId?: string

  // Champs Claim "racine"
  orderId:       string
  // Identifiant du client côté boutique (Customer_ID du dataset ML).
  customerId?:   string | null
  customerName:  string
  customerEmail: string
  customerPhone: string | null
  productName:   string
  description:   string
  type:          'EXCHANGE' | 'REFUND' | 'REPAIR'  // choix client (desired_resolution)
  source:        'API' | 'HOSTED_PAGE'
  ipAddress?:    string | null
  orderDate?:    Date | null
  // Livraison, si la boutique l'a donnée : le délai de retour en part.
  deliveryDate?: Date | null

  // Instant où le client final a explicitement accepté le traitement de ses
  // données. Exigé sur les deux canaux : le portail hébergé le recueille avec
  // son propre bloc, le formulaire embarqué avec la section `consent` de la
  // définition du formulaire. Null uniquement pour un appelant interne qui
  // court-circuiterait la soumission.
  dataConsentAt?: Date | null

  // Portail de retour sans compte : false si le transporteur ne fournit pas le
  // téléphone du colis (« téléphone non vérifié », affiché au marchand), true
  // s'il a été comparé. Absent ou null : non applicable (canal par clé API).
  customerPhoneVerified?: boolean | null

  // Champs alimentant `prediction` (14 champs canoniques de base)
  prediction: {
    orderTotal?:      number | null
    customerAge?:     number | null
    orderAddress?:    string | null
    productPrice?:    number | null
    shippingCost?:    number | null
    paymentMethod?:   string | null
    customerGender?:  string | null
    customerWilaya?:  string | null
    shippingMethod?:  string | null
    productCategory?: string | null
    productQuantity?: number | null
  }

  // Payload ML brut. Si fourni, on tente une prédiction synchrone et on
  // persiste mlInput pour reprise par le worker /api/cron/retry-ml.
  // Typé `object` pour accepter à la fois MLPayload (interface fermée) et
  // un Record générique sans avoir besoin de cast côté appelant.
  mlPayload?: object | null

  // Réclamation hors politique vendeur. Quand il est fourni, le claim est
  // refusé d'office : aucune prédiction n'est demandée (le ML n'a rien à
  // arbitrer, la règle est déterministe) et le vendeur ne le voit pas.
  // Le `mlInput` reste persisté : ces réclamations sont précisément les
  // exemples négatifs qui manquent au dataset d'entraînement.
  //
  // `notify` : envoyer le mail de refus au client. Vrai sur la page hébergée,
  // où Flowmerce porte la relation client. Faux sur les API directes : la
  // boutique reçoit un 422 et informe son client elle-même — un mail de notre
  // part ferait doublon avec le sien.
  policyViolation?: { code: string; message: string; notify: boolean } | null

  // Colis du transporteur, quand le marchand a une intégration livraison
  // active (lib/delivery/claim-verification). Créé avec la réclamation, dans la
  // même transaction. Absent : comportement d'origine.
  shipment?: ClaimShipmentRecord | null
}

export type IngestClaimResult =
  | {
      ok: true
      claim: {
        id:           string
        status:       'PENDING' | 'APPROVED' | 'REJECTED' | 'IN_PROGRESS'
        type:         'EXCHANGE' | 'REFUND' | 'REPAIR'
        createdAt:    Date
        aiDecision:   AIDecision | null
        fraudScore:     number
        autoApproved:   boolean
        autoRejected:   boolean
        policyRejected: boolean
      }
      customerPastReturns: number
    }
  | {
      ok: false
      code: 'DUPLICATE_CLAIM'
      /** `product` : ce produit du colis est déjà réclamé ; `order` : la commande l'est. */
      scope: 'order' | 'product'
      existingClaimId?: string
    }

// ─────────────────────────────────────────────────────────────
// Service principal
// ─────────────────────────────────────────────────────────────
export async function ingestClaim(input: IngestClaimInput): Promise<IngestClaimResult> {
  const customerEmailNorm = input.customerEmail.trim().toLowerCase()
  const customerPhoneNorm = input.customerPhone?.trim() || null
  const customerIdNorm    = input.customerId?.trim() || null
  const policyViolation   = input.policyViolation ?? null
  const shipment          = input.shipment ?? null
  const orderLineKey      = orderLineKeyFor(shipment)
  const duplicateScope    = orderLineKey ? 'product' : 'order'

  // 1. Fraud score
  const { record: fraudRecord } = await findOrCreateFraudRecord(
    customerEmailNorm,
    customerPhoneNorm ?? undefined,
  )

  // 1 bis. Retours précédents expliqués par un problème collectif sur un
  // produit : ils ne doivent pas pénaliser le client. Même calcul que
  // /api/predict (computeCustomerFraudScore). Best-effort — un échec de
  // lecture retombe sur le score brut, exactement le comportement antérieur.
  const { adjusted, explanation } = await computeCustomerFraudScore(
    fraudRecord,
    { email: customerEmailNorm, phone: customerPhoneNorm },
    { origin: 'ingestion', vendorId: input.vendor.id },
  )

  const fraudScore  = adjusted.adjustedScore
  // Nombre RÉEL de retours (Customer_Past_Returns) : c'est un fait, il n'est
  // pas corrigé. Seuls le score et le drapeau « suspect » le sont.
  const pastReturns = fraudRecord.totalClaims

  // Trace de l'ajustement, dans les logs (main n'a pas de colonne pour la
  // conserver sur la réclamation). Les retours d'autres boutiques n'y
  // apparaissent que comptés : leurs identifiants n'ont pas à être lisibles
  // depuis la réclamation de ce vendeur.
  if (explanation.discount > 0) {
    const own = explanation.explained.filter(e => e.vendorId === input.vendor.id)
    log.info('claim_ingestion.fraud_adjusted', {
      vendorId:              input.vendor.id,
      orderId:               input.orderId,
      rawScore:              adjusted.rawScore,
      adjustedScore:         adjusted.adjustedScore,
      pastReturns:           adjusted.pastReturns,
      adjustedPastReturns:   adjusted.adjustedPastReturns,
      discount:              explanation.discount,
      explainedOwnVendor:    own.length,
      explainedOtherVendors: explanation.explained.length - own.length,
      explained:             own.map(({ claimId, productKey, reason, confidence, discount }) =>
        ({ claimId, productKey, reason, confidence, discount })),
    })
  }

  // 2. Prediction canonique (14 champs de base, sans aiDecision plat).
  // Le résultat ML sera mergé en plus si l'appel réussit (étape 5).
  const predictionData = buildPrediction({
    shopName:        input.vendor.companyName,
    customerId:      customerIdNorm,
    customerPhone:   customerPhoneNorm,
    ...input.prediction,
  })

  // 2 bis. Enrichissement du payload ML avec les signaux que seul ingestClaim
  // connaît (fraud score, past returns, seuil suspicious). Fait AVANT la
  // création pour que `mlInput` persisté soit exactement le payload envoyé au
  // ML — sinon les placeholders à 0 de buildMLPayload restent en base et
  // repartent tels quels à l'export /save_claim et au worker retry-ml.
  const returnPolicy = input.mlPayload
    ? await prisma.returnPolicy.findUnique({ where: { vendorId: input.vendor.id } })
    : null

  const enrichedMlPayload = input.mlPayload
    ? {
        ...input.mlPayload,
        // Identité client : la valeur passée à ingestClaim fait foi (elle est
        // aussi persistée en colonne). Sans valeur, on laisse celle du payload.
        ...(customerIdNorm ? { Customer_ID: customerIdNorm } : {}),
        Fraud_Score:           fraudScore,
        Customer_Past_Returns: pastReturns,
        // Sur le nombre AJUSTÉ : un client n'est pas marqué suspect parce
        // qu'un produit défaillant l'a fait revenir plusieurs fois.
        Is_Suspicious:
          adjusted.adjustedPastReturns >= (returnPolicy?.fraudReturnThreshold ?? 4) ? 1 : 0,
      }
    : null

  // 3. Création atomique : dédup (vendorId, orderId, orderLineKey) + incrément
  //    fraud record. La lecture préalable donne l'identifiant du doublon ; la
  //    garantie face aux soumissions simultanées est l'index unique (P2002).
  let claim
  try {
    claim = await prisma.$transaction(async (tx) => {
      const dup = await tx.claim.findFirst({
        where:  { vendorId: input.vendor.id, orderId: input.orderId, orderLineKey },
        select: { id: true },
      })
      if (dup) {
        throw Object.assign(new Error('DUPLICATE_CLAIM'), {
          code: 'DUPLICATE_CLAIM',
          existingClaimId: dup.id,
        })
      }

      // À la création, type = choix du client (input.type). Le ML peut
      // recommander une autre résolution dans aiDecision, mais ne modifie
      // jamais type. L'UI montre les deux côte à côte.
      const created = await tx.claim.create({
        data: {
          vendorId:      input.vendor.id,
          apiKeyId:      input.apiKeyId ?? null,
          orderId:       input.orderId,
          orderLineKey,
          customerId:    customerIdNorm,
          customerName:  input.customerName.trim(),
          customerEmail: customerEmailNorm,
          customerPhone: customerPhoneNorm,
          productName:   input.productName.trim(),
          orderDate:     input.orderDate ?? null,
          deliveryDate:  input.deliveryDate ?? null,
          type:          input.type,
          description:   input.description,
          source:        input.source,
          dataConsentAt: input.dataConsentAt ?? null,
          customerPhoneVerified: input.customerPhoneVerified ?? null,
          // Hors politique : refus immédiat et définitif, le claim naît
          // tranché. Sinon PENDING, en attente du ML ou du vendeur.
          status:        policyViolation ? 'REJECTED' : 'PENDING',
          processedAt:   policyViolation ? new Date() : null,
          policyRejected: !!policyViolation,
          fraudScore,
          ipAddress:     input.ipAddress ?? null,
          aiDecision:    policyViolation ? 'Reject' : null,
          // Un refus hors politique vient d'une règle métier déterministe, pas
          // du modèle : c'est un label exploitable à l'entraînement (C-04).
          resolutionSource: policyViolation ? 'POLICY_RULE' : null,
          // Refus d'office : la décision est prise à la création, elle entre
          // dans l'historique avec la règle qui l'a motivée.
          ...(policyViolation && {
            decisionEvents: {
              create: {
                previousStatus:   null,
                newStatus:        'REJECTED',
                previousDecision: null,
                newDecision:      'Reject',
                actorType:        'SYSTEM',
                actor:            `policy:${policyViolation.code}`,
                origin:           'policy',
                reason:           policyViolation.message,
              },
            },
          }),
          prediction:    (policyViolation
            ? { ...predictionData, policyViolation }
            : predictionData) as unknown as Prisma.InputJsonValue,
          mlInput:       enrichedMlPayload
            ? (enrichedMlPayload as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          ...(shipment && { shipment: { create: shipment } }),
        },
      })

      await tx.customerFraudRecord.update({
        where: { id: fraudRecord.id },
        data:  { totalClaims: { increment: 1 }, lastClaimAt: new Date() },
      })

      return created
    })
  } catch (err: unknown) {
    const e = err as { code?: string; existingClaimId?: string }
    if (e?.code === 'DUPLICATE_CLAIM' || e?.code === 'P2002') {
      return { ok: false, code: 'DUPLICATE_CLAIM', scope: duplicateScope, existingClaimId: e.existingClaimId }
    }
    throw err
  }

  // 4. Best-effort : recompute network signals + lastUsedAt apiKey
  recomputeNetworkSignals(customerEmailNorm, customerPhoneNorm).catch((e) =>
    log.error('claim_ingestion.recompute_network_error', { err: String(e) }),
  )
  if (input.apiKeyId) {
    prisma.apiKey
      .update({ where: { id: input.apiKeyId }, data: { lastUsedAt: new Date() } })
      .catch((e) => log.error('claim_ingestion.api_key_update_error', { err: String(e) }))
  }

  // 4 bis. Hors politique : le dossier est clos avant même le ML. On notifie le
  // client (il a soumis, il mérite une réponse) et on s'arrête là — pas de
  // prédiction, pas d'auto-approve, rien à afficher au vendeur.
  if (policyViolation) {
    if (policyViolation.notify) {
      // Payload construit hors de la closure : `claim` est un `let`, son type
      // ne serait pas conservé à l'intérieur.
      const notification: NotificationPayload = {
        claimId:       claim.id,
        customerName:  claim.customerName,
        customerEmail: claim.customerEmail,
        customerPhone: claim.customerPhone,
        orderId:       claim.orderId,
        status:        'REJECTED',
        aiDecision:    'Reject',
        claimType:     claim.type,
        note:          policyViolation.message,
      }
      // after() : l'envoi survit à la fin de la réponse (Vercel).
      after(() =>
        notifyCustomer(notification)
          .catch((err) => log.error('claim_ingestion.notification_error', { err: String(err) })),
      )
    }

    log.info('claim_ingestion.policy_rejected', {
      claimId:  claim.id,
      vendorId: input.vendor.id,
      orderId:  input.orderId,
      code:     policyViolation.code,
      notified: policyViolation.notify,
    })

    return {
      ok: true,
      claim: {
        id:             claim.id,
        status:         claim.status,
        type:           input.type,
        createdAt:      claim.createdAt,
        aiDecision:     'Reject',
        fraudScore,
        autoApproved:   false,
        autoRejected:   true,
        policyRejected: true,
      },
      customerPastReturns: pastReturns,
    }
  }

  // 4 ter. Le vendeur est prévenu (WhatsApp) de toute réclamation qu'il aura à
  // voir — donc pas d'un refus d'office, qui lui est masqué. Au mieux : la
  // création n'attend pas l'envoi et n'en dépend pas. Le motif est lu là où
  // le reste du tableau de bord le lit (mlInput, puis la description).
  notifyVendorNewClaim({
    claimId:      claim.id,
    vendorId:     input.vendor.id,
    orderId:      claim.orderId,
    customerName: claim.customerName,
    returnReason: extractReturnReason(claim.mlInput, claim.description),
    type:         claim.type,
  }).catch((err) => log.error('claim_ingestion.vendor_notification_error', { err: String(err) }))

  // 5. Appel ML (si payload fourni) — sur le payload enrichi persisté en 2 bis.
  //
  // 6. Décision : `applyMLDecision` porte la totalité de la règle métier
  //    (statut, notification, traçabilité de l'origine). Le worker de reprise
  //    /api/cron/retry-ml appelle exactement la même fonction : il n'existe
  //    plus qu'une seule implémentation de la décision (C-05).
  let finalAiDecision: AIDecision | null = null
  let autoApproved = false
  let autoRejected = false

  // ML désactivé (ML_ENABLED !== "true") : aucun appel, la réclamation reste
  // PENDING avec aiDecision/aiScore nuls, mlFailed=false et mlAttempts=0. Le
  // marchand la tranche à partir de la résolution demandée par le client, et
  // le client reçoit « en cours de traitement » (6 bis), puis la décision à ce
  // moment-là. `mlInput` reste persisté.
  const mlEnabled = env.ML_ENABLED === 'true'

  if (enrichedMlPayload && mlEnabled) {
    const mlResult = await callMLPredict(enrichedMlPayload, {
      context: { claimId: claim.id, vendorId: input.vendor.id, origin: 'ingestion' },
    })
    if (mlResult.ok) {
      const outcome = await applyMLDecision(
        {
          id:            claim.id,
          vendorId:      input.vendor.id,
          status:        claim.status,
          type:          claim.type,
          orderDate:     input.orderDate ?? null,
          deliveredAt:   shipment?.deliveredAt ?? null,
          shipment,
          customerPhoneVerified: input.customerPhoneVerified ?? null,
          deliveryDate:  input.deliveryDate ?? null,
          prediction:    claim.prediction,
          customerName:  claim.customerName,
          customerEmail: claim.customerEmail,
          customerPhone: claim.customerPhone,
          orderId:       claim.orderId,
          returnReason:  returnReasonOf(enrichedMlPayload),
        },
        mlResult.prediction,
        { returnPolicy, origin: 'ingestion' },
      )

      finalAiDecision = outcome.decision
      autoApproved    = outcome.autoApproved
      autoRejected    = outcome.autoRejected
      claim = { ...claim, status: outcome.status, aiDecision: outcome.decision }
    } else {
      await prisma.claim
        .update({
          where: { id: claim.id },
          data:  { mlFailed: true, mlAttempts: { increment: mlResult.attempts } },
        })
        .catch((e) => log.error('claim_ingestion.ml_failure_flag_error', { err: String(e) }))
      log.warn('claim_ingestion.ml_failed', {
        claimId:  claim.id,
        error:    mlResult.error,
        timedOut: mlResult.timedOut,
        attempts: mlResult.attempts,
      })
    }
  }

  // 6 bis. Client : une décision immédiate (refus ou approbation automatique)
  //    lui a déjà été envoyée par applyMLDecision. Sinon — modèle désactivé ou
  //    en échec, décision laissée au vendeur —, il est prévenu que sa demande
  //    est en cours de traitement ; la décision finale suivra quand elle sera
  //    prise. Payload construit hors de la closure (`claim` est un `let`).
  if (!autoApproved && !autoRejected) {
    const received: NotificationPayload = {
      claimId:       claim.id,
      customerName:  claim.customerName,
      customerEmail: claim.customerEmail,
      customerPhone: claim.customerPhone,
      orderId:       claim.orderId,
      status:        'PENDING',
      aiDecision:    null,
      claimType:     claim.type,
      note:          null,
    }
    after(() =>
      notifyCustomer(received)
        .catch((err) => log.error('claim_ingestion.in_progress_notification_error', { err: String(err) })),
    )
  }

  // 7. Telegram (vendeur) : après l'analyse, pour inclure la recommandation
  //    du modèle. Au mieux, comme WhatsApp : la création n'en dépend pas.
  //    after() : l'envoi survit à la fin de la réponse (Vercel).
  const claimId     = claim.id
  const autoApplied = autoApproved || autoRejected
  after(() =>
    telegramNotifyVendorNewClaim(claimId, { autoApplied })
      .catch((err) => log.error('claim_ingestion.vendor_telegram_error', { err: String(err) })),
  )

  log.info('claim_ingestion.created', {
    claimId:  claim.id,
    vendorId: input.vendor.id,
    orderId:  input.orderId,
    source:   input.source,
    type:     claim.type,
    autoApproved,
    autoRejected,
  })

  return {
    ok: true,
    claim: {
      id:             claim.id,
      status:         claim.status,
      type:           input.type,
      createdAt:      claim.createdAt,
      aiDecision:     finalAiDecision,
      fraudScore,
      autoApproved,
      autoRejected,
      policyRejected: false,
    },
    customerPastReturns: pastReturns,
  }
}
