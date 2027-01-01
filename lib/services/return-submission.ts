// lib/services/return-submission.ts — Flowmerce
//
// Canal unique de soumission d'une demande de retour.
//
// Les deux usages — formulaire embarqué côté boutique et portail white-label
// hébergé — partagent la totalité de la logique métier : construction du
// formulaire, validation des réponses contre sa définition, rate limiting,
// contrôle de la politique de retour, payload ML et ingestion.
//
// Ce qui les distingue tient entièrement dans le `SubmissionContext` que
// l'appelant résout en amont (cf. return-credentials.ts) :
//
//   • `prefill`      valeurs déjà connues du serveur, qui priment sur les
//                    réponses du client et ne lui sont pas redemandées ;
//   • `lockedFields` champs dont la valeur ne peut JAMAIS venir du client,
//                    même absente du prefill (logistique : un client final ne
//                    doit pas pouvoir influencer le score en déclarant ses
//                    propres frais de livraison) ;
//   • `audience`     à qui s'adresse la réponse HTTP — une boutique a besoin
//                    d'un statut d'erreur exploitable, un client final d'une
//                    explication ;
//   • `source`       API ou HOSTED_PAGE, reporté tel quel sur la réclamation.
//
// Ce module n'importe volontairement PAS `@/lib/prisma` : toute lecture en
// base (clé API, session de retour) appartient à la résolution du contexte.
// Accès délégués : l'intégration livraison du marchand et la vérification du
// colis (lib/delivery/claim-verification.ts), puis, après coup, le jeton du
// lien Telegram de l'écran de confirmation (lib/telegram/links.ts).

import { NextResponse, type NextRequest } from 'next/server'
import { checkRateLimit }            from '@/lib/rate-limit'
import {
  buildReturnForm,
  merchantFieldIds,
  PRODUCT_CATEGORY_FIELD_ID,
}                                    from '@/lib/services/return-form-builder'
import { CONSENT_FIELD_ID, TRAINING_CONSENT_FIELD_ID } from '@/lib/customer-consent'
import { vendorCategoryList }        from '@/lib/vendor-categories'
import {
  isPresent,
  validateReturnFormAnswers,
}                                    from '@/lib/services/return-form-validation'
import { buildMLPayload }            from '@/lib/services/ml'
import { checkReturnPolicy, isPermanentPolicyViolation } from '@/lib/services/return-policy'
import { ingestClaim }               from '@/lib/services/claim-ingestion'
import { computeAgeFromBirthDate, parseOrderDate, daysSinceDelivery, returnDelayDays } from '@/lib/utils'
import { log }                       from '@/lib/logger'
import { createClaimLinkUrl }        from '@/lib/telegram/links'
import { verifyClaimShipment, type ClaimShipmentRecord } from '@/lib/delivery/claim-verification'
import { customerPhoneBlock } from '@/lib/delivery/customer-phone'
import type { DeliveryProvider, ReturnPolicy, Vendor } from '@prisma/client'

const HTML_RE  = /<[^>]*>/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// ─────────────────────────────────────────────────────────────
// Contexte de soumission
// ─────────────────────────────────────────────────────────────

// 'merchant' : une plateforme appelle pour son client. Elle doit recevoir un
//              statut d'erreur exploitable (422) et informe son client
//              elle-même — d'où `notify: false` sur les refus de politique.
// 'customer' : le client final soumet lui-même depuis la page hébergée.
//              Flowmerce porte la relation client : la demande est toujours
//              enregistrée (201) et le refus lui est expliqué par mail.
export type SubmissionAudience = 'merchant' | 'customer'

export interface SubmissionPrefill {
  orderId?:         string | null
  customerId?:      string | null
  customerName?:    string | null
  customerEmail?:   string | null
  customerPhone?:   string | null
  customerWilaya?:  string | null
  customerAge?:     number | null
  customerGender?:  string | null
  paymentMethod?:   string | null
  shippingMethod?:  string | null
  shippingCost?:    number | null
  productName?:     string | null
  /** SKU du produit réclamé : sert à le retrouver dans le colis du transporteur. */
  productSku?:      string | null
  productPrice?:    number | null
  productQuantity?: number | null
  orderTotal?:      number | null
  orderDate?:       string | null
  /**
   * Livraison, annoncée par la boutique seulement. Absente de
   * `PREFILL_BY_FIELD` : jamais lue dans les réponses du client, qui pourrait
   * sinon rallonger son délai lui-même.
   */
  deliveryDate?:    Date | null
  shopName?:        string | null
  /**
   * Portail de retour sans compte : colis retrouvé par le client (n° de suivi
   * saisi, transporteur qui l'a trouvé). La vérification du colis à la
   * soumission interroge CE transporteur avec CE n° de suivi. Jamais lus du
   * body : seule la session les porte.
   */
  trackingNumber?:        string | null
  deliveryProvider?:      DeliveryProvider | null
  /** Portail : false si le transporteur ne fournit pas le téléphone du colis. */
  customerPhoneVerified?: boolean | null
}

export type SubmissionVendor = Pick<Vendor, 'companyName' | 'website'> & {
  vendorCategories?: string[]
}

export interface SubmissionContext {
  vendorId:     string
  /** Null pour une session ouverte par le portail public, sans clé API. */
  apiKeyId:     string | null
  vendor:       SubmissionVendor
  returnPolicy: ReturnPolicy | null
  audience:     SubmissionAudience
  source:       'API' | 'HOSTED_PAGE'
  prefill:      SubmissionPrefill
  /** Champs du formulaire dont la valeur vient exclusivement du serveur. */
  lockedFields: Set<string>
  /**
   * Second compteur de rate limit, par client et par jour (anti empoisonnement
   * du score de fraude). Inutile quand le jeton de soumission est déjà à usage
   * unique, comme sur la page hébergée.
   */
  perCustomerLimit: boolean
  /** Appelé une fois la réclamation acceptée en base (marquage du jeton). */
  onAccepted?: () => Promise<void>
}

// Correspondance champ de formulaire → clé de prefill. Un champ absent de
// cette table n'est jamais pré-rempli et vient toujours du client.
const PREFILL_BY_FIELD: Record<string, keyof SubmissionPrefill> = {
  order_id:        'orderId',
  customer_id:     'customerId',
  customer_name:   'customerName',
  customer_email:  'customerEmail',
  customer_phone:  'customerPhone',
  customer_wilaya: 'customerWilaya',
  payment_method:  'paymentMethod',
  shipping_method: 'shippingMethod',
  shipping_cost:   'shippingCost',
  product_name:    'productName',
  order_date:      'orderDate',
}

// Table figée : la paire (champ, clé) est parcourue à chaque soumission, elle
// est matérialisée une fois pour toutes au chargement du module.
const PREFILL_ENTRIES = Object.entries(PREFILL_BY_FIELD) as
  ReadonlyArray<readonly [string, keyof SubmissionPrefill]>

/** IP appelante, telle que vue derrière le proxy de déploiement. */
export function clientIp(req: NextRequest): string {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? req.headers.get('x-real-ip')
      ?? 'unknown'
}

// ─────────────────────────────────────────────────────────────
// Soumission
// ─────────────────────────────────────────────────────────────

export interface SubmitReturnInput {
  ctx:  SubmissionContext
  body: Record<string, unknown>
  ip:   string
}

export async function submitReturn({ ctx, body, ip }: SubmitReturnInput): Promise<NextResponse> {
  const isMerchant = ctx.audience === 'merchant'

  // ── 1. Réponses du client ────────────────────────────────────────────────
  // `answers` (formulaire dynamique) ou body plat (intégrations historiques).
  const rawAnswers: Record<string, unknown> =
    body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers)
      ? body.answers as Record<string, unknown>
      : body

  // ── 1 bis. Accords du client ─────────────────────────────────────────────
  // `data_consent`, obligatoire : traiter la réclamation et calculer le score de
  // risque. La case cochée dans un navigateur ne prouve rien : la garde est ici,
  // et l'horodatage part en base avec la réclamation.
  //
  // Deux provenances, parce qu'il y a deux façons légitimes de le recueillir :
  //   · `answers.data_consent` — le champ de la section `consent` du formulaire,
  //     rendu tel quel par le formulaire embarqué chez la boutique ;
  //   · `body.data_consent`    — accord donné hors formulaire, ce que fait le
  //     portail hébergé avec son propre bloc explicatif.
  //
  // La validation du formulaire ne suffit pas à l'exiger : `isPresent(false)`
  // est vrai, donc une case décochée passerait le contrôle « champ requis ».
  // Seule la comparaison stricte ci-dessous ferme la porte.
  //
  // `data_training_consent`, facultatif : améliorer le modèle. Mêmes provenances.
  // Absent (ancien formulaire) ou toute autre valeur que `true` : pas d'accord,
  // et la demande est traitée de la même façon.
  const accepted = (fieldId: string) =>
    body[fieldId] === true || rawAnswers[fieldId] === true
  const now = new Date()
  const consentGiven          = accepted(CONSENT_FIELD_ID)
  const trainingConsentGiven  = accepted(TRAINING_CONSENT_FIELD_ID)
  const dataConsentAt         = consentGiven ? now : null
  const dataTrainingConsentAt = trainingConsentGiven ? now : null

  if (!consentGiven) {
    return NextResponse.json(
      {
        error: isMerchant
          ? `Consentement du client requis : transmettez ${CONSENT_FIELD_ID} = true dans answers, `
            + 'après acceptation explicite de la section « consent » du formulaire.'
          : 'Vous devez accepter le traitement de vos données pour envoyer votre demande.',
        code:  'CONSENT_REQUIRED',
      },
      { status: 400 },
    )
  }

  // ── 2. Définition du formulaire du vendeur ───────────────────────────────
  // Construite avant la fusion : c'est elle qui désigne les champs `merchant`,
  // donc ceux que le client final n'a pas le droit de renseigner.
  // Sans l'option `customerPhoneRequired` : le téléphone exigé par le
  // transporteur est contrôlé plus bas (étape 6 bis), avec son code dédié
  // CUSTOMER_PHONE_REQUIRED, toujours avant les limites de tentatives.
  const form = buildReturnForm(ctx.vendor, ctx.returnPolicy)

  // Face à un client final, tout champ `merchant` est verrouillé — la règle est
  // dérivée du formulaire, pas d'une liste en dur : un futur champ boutique
  // sera protégé sans rien changer ici. Face à une plateforme, au contraire,
  // ces champs sont précisément ce qu'elle est censée transmettre depuis ses
  // données de commande.
  // Un seul jeu suffit pour les deux rôles : il porte les champs verrouillés à
  // l'entrée, puis s'enrichit des champs effectivement pré-remplis. Les deux
  // populations sont traitées à l'identique en aval — valeur non revalidée —
  // et un champ n'est jamais testé après y avoir été ajouté (une entrée de
  // PREFILL_BY_FIELD est visitée une fois).
  const serverControlled = new Set<string>(ctx.lockedFields)
  if (!isMerchant) {
    for (const id of merchantFieldIds(form)) serverControlled.add(id)
  }

  // Fusion prefill ↔ réponses : la valeur serveur prime toujours ; un champ
  // verrouillé ignore purement et simplement ce que le client a envoyé.
  const answers: Record<string, unknown> = { ...rawAnswers }

  // Le consentement est désormais un champ requis de la définition, mais le
  // portail le donne à la racine du body : sans cette normalisation, la
  // validation le réclamerait dans `answers` alors qu'il a déjà été contrôlé.
  // À ce stade il est acquis — l'étape 1 bis a renvoyé 400 sinon.
  answers[CONSENT_FIELD_ID] = true
  // Facultatif : une valeur mal formée vaut « non », jamais un refus d'envoi.
  answers[TRAINING_CONSENT_FIELD_ID] = trainingConsentGiven

  for (const [fieldId, prefillKey] of PREFILL_ENTRIES) {
    const value = ctx.prefill[prefillKey]
    if (isPresent(value)) {
      answers[fieldId] = value
      serverControlled.add(fieldId)
    } else if (serverControlled.has(fieldId)) {
      delete answers[fieldId]
    }
  }

  // ── 3. Validation contre la définition du formulaire du vendeur ──────────
  // Les champs renseignés par le serveur ne sont pas revalidés : leur valeur a
  // déjà été contrôlée à la création du jeton de session ou vient de la
  // plateforme elle-même. `desired_resolution` est comparé en majuscules aux
  // options du formulaire.
  // Normalisée en place : `answers` est déjà une copie locale, la réécrire
  // évite de dupliquer tout l'objet juste pour la validation.
  const desiredResolution = String(answers.desired_resolution ?? '').trim().toUpperCase()
  answers.desired_resolution = desiredResolution

  const validationError = validateReturnFormAnswers(form, answers, { skipFields: serverControlled })
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 })
  }

  // ── 4. Mapping des réponses validées vers les champs métier ──────────────
  const str = (k: string): string => {
    const v = answers[k]
    return v == null ? '' : String(v).trim()
  }
  const numOrNull = (k: string): number | null => {
    const v = answers[k]
    if (v == null || v === '') return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  const intPos = (k: string): number | null => {
    // `Number.isFinite` reste nécessaire : parseInt renvoie Infinity sur une
    // suite de chiffres assez longue pour dépasser Number.MAX_VALUE.
    const n = parseInt(String(answers[k]), 10)
    return Number.isFinite(n) && n > 0 ? n : null
  }

  const orderId       = str('order_id')
  const customerId    = str('customer_id')    || null
  const customerName  = str('customer_name')
  const customerEmail = str('customer_email').toLowerCase()
  const customerPhone = str('customer_phone') || str('customer_telephone') || null
  const productName   = str('product_name')
  // SKU : de la session sur la page hébergée, jamais saisi par le client final
  // (il orienterait le rapprochement avec le colis) ; de la boutique via l'API.
  const productSku    = (ctx.prefill.productSku?.trim() || (isMerchant ? str('product_sku') : '')) || null
  // N° de suivi du colis d'origine (champ boutique `tracking_number`,
  // facultatif) : transmis par la boutique via l'API, jamais saisi par le
  // client final dans le formulaire (il désignerait lui-même le colis à
  // vérifier). Exception : la session du portail sans compte, qui porte le n°
  // de suivi du colis que le serveur a retrouvé et contrôlé à son ouverture.
  const trackingNumber =
    (ctx.prefill.trackingNumber?.trim() || (isMerchant ? str('tracking_number') : '')) || null
  const reason        = str('reason')
  const description   = str('description')
  const orderAddress    = str('order_address')    || null
  const shopName        = ctx.prefill.shopName || str('shop_name') || ctx.vendor.companyName

  // Catégorie du produit réclamé, déterminée une fois pour toutes : la même
  // valeur sert à la politique, à l'enregistrement et au ML.
  const { productCategory, categoryRules } = resolveProductCategory(
    ctx.vendor.vendorCategories,
    str(PRODUCT_CATEGORY_FIELD_ID) || null,
  )

  // Données de commande : le prefill prime, sinon les réponses.
  const productPrice    = ctx.prefill.productPrice    ?? numOrNull('product_price')
  const productQuantity = ctx.prefill.productQuantity ?? intPos('order_quantity') ?? intPos('product_quantity')
  const orderTotal      = ctx.prefill.orderTotal      ?? numOrNull('order_total')

  // Livraison : toujours issue du prefill quand le champ est verrouillé, avec
  // repli neutre — jamais une valeur déclarée par le client final.
  const shippingMethod = str('shipping_method') || 'Standard'
  const shippingCost   = numOrNull('shipping_cost') ?? 0
  const paymentMethod  = str('payment_method')  || 'Unknown'
  const customerWilaya = str('customer_wilaya') || 'Unknown'

  // Profil client : features ML Customer_Age / Customer_Gender. Le formulaire
  // ne les demande pas — elles viennent de la boutique. Le repli d'âge ne
  // s'applique que sur la page hébergée, où l'absence de valeur est normale ;
  // côté API, un âge inconnu reste inconnu plutôt qu'inventé.
  const customerGender = ctx.prefill.customerGender || str('customer_gender') || 'Unknown'
  const customerAge    = ctx.prefill.customerAge
                      ?? computeAgeFromBirthDate(answers.customer_birth_date)
                      ?? numOrNull('customer_age')
                      ?? (isMerchant ? null : 30)

  // ── 5. Garde-fous sur les valeurs hors formulaire ────────────────────────
  // Ils couvrent ce que la validation du formulaire ne voit pas : champs
  // pré-remplis par le serveur et champs libres absents de la définition.
  if (!customerEmail || !orderId || !productName || !reason || !desiredResolution) {
    return NextResponse.json(
      { error: 'Champs requis : customer_email, order_id, product_name, reason, desired_resolution' },
      { status: 400 },
    )
  }
  if (!EMAIL_RE.test(customerEmail) || customerEmail.length > 254) {
    return NextResponse.json({ error: 'Email invalide' }, { status: 400 })
  }
  if (orderId.length > 200 || customerName.length > 200 || productName.length > 500 ||
      (productSku && productSku.length > 200) || (trackingNumber && trackingNumber.length > 100)) {
    return NextResponse.json({ error: 'Champ trop long' }, { status: 400 })
  }
  if (HTML_RE.test(shopName) || (orderAddress && HTML_RE.test(orderAddress)) ||
      (productSku && HTML_RE.test(productSku)) || (trackingNumber && HTML_RE.test(trackingNumber))) {
    return NextResponse.json({ error: 'Contenu HTML non autorisé' }, { status: 400 })
  }

  // ── 6. Date de commande ──────────────────────────────────────────────────
  // Une commande dans le futur est une erreur d'intégration : refusée plutôt
  // que ramenée à un Days_to_Return de 0 qui polluerait le dataset. Quand la
  // date vient du serveur, elle a déjà été validée en amont : une valeur
  // aberrante y retombe sur `null` au lieu de bloquer un client final qui n'y
  // peut rien.
  const orderDateFromServer = isPresent(ctx.prefill.orderDate)
  const parsedOrderDate = parseOrderDate(answers.order_date)
  if (!parsedOrderDate.ok && !orderDateFromServer) {
    return NextResponse.json(
      {
        error: parsedOrderDate.reason === 'future'
          ? 'order_date ne peut pas être dans le futur'
          : 'order_date invalide (date ISO-8601 attendue)',
      },
      { status: 400 },
    )
  }
  let orderDate      = parsedOrderDate.ok ? parsedOrderDate.date : null
  const deliveryDate = ctx.prefill.deliveryDate ?? null
  // Date de commande saisie par le client : après la livraison annoncée par la
  // boutique, elle est fausse et rallongerait son délai. Ignorée.
  if (!orderDateFromServer && orderDate && deliveryDate && orderDate > deliveryDate) orderDate = null
  const daysToReturn = daysSinceDelivery(orderDate, deliveryDate)

  // ── 6 bis. Téléphone exigé par le transporteur ───────────────────────────
  // Marchand dont le transporteur masque le téléphone du colis (Yalidine) :
  // sans téléphone utilisable, refus AVANT les limites de tentatives, pour
  // qu'une demande à compléter ne consomme pas une tentative. Lecture en base
  // seulement, et seulement quand le téléphone manque.
  const phoneBlock = await customerPhoneBlock(ctx.vendorId, customerPhone)
  if (phoneBlock) {
    log.info('delivery.claim_verification', { vendorId: ctx.vendorId, blocked: phoneBlock.code, stage: 'before_rate_limit' })
    return NextResponse.json({ error: phoneBlock.message, code: phoneBlock.code }, { status: 422 })
  }

  // ── 7. Rate limiting ─────────────────────────────────────────────────────
  const allowed = await checkRateLimit(`${ip}:${orderId}`)
  if (!allowed) {
    return NextResponse.json(
      { error: 'Trop de tentatives pour cette commande. Réessayez dans 1 heure.' },
      { status: 429 },
    )
  }

  if (ctx.perCustomerLimit) {
    const today = new Date().toISOString().slice(0, 10)
    const allowedPerCustomer = await checkRateLimit(
      `vendor:${ctx.vendorId}:email:${customerEmail}:${today}`,
      3,
      24 * 60 * 60 * 1000,
    )
    if (!allowedPerCustomer) {
      return NextResponse.json(
        { error: "Trop de demandes pour ce client aujourd'hui. Réessayez demain." },
        { status: 429 },
      )
    }
  }

  // ── 7 bis. Colis chez le transporteur ────────────────────────────────────
  // Seulement si le marchand a une intégration livraison active ; sinon
  // `skipped` et rien ne change. Après le rate limiting : une rafale de
  // soumissions ne doit pas se traduire en appels au transporteur. Un colis
  // pas encore livré, ou retourné, arrête la soumission : rien n'est créé et
  // le lien de retour reste utilisable.
  const verification = await verifyClaimShipment({
    vendorId:   ctx.vendorId,
    orderId,
    customerPhone,
    productSku,
    productName,
    trackingNumber,
    orderDate,
    // Portail : le transporteur chez qui le colis a été retrouvé.
    provider:   ctx.prefill.deliveryProvider ?? null,
    // Société de livraison indiquée par le client sur la page hébergée,
    // facultative : à la racine du body, hors `answers` et hors définition
    // du formulaire (GET /api/v1/return-form ne la connaît pas). Validée par
    // la vérification contre les transporteurs du marchand. Ignorée pour
    // l'API boutique, dont le contrat ne la prévoit pas.
    carrierHint: !isMerchant && typeof body.delivery_carrier === 'string'
      ? body.delivery_carrier.slice(0, 40)
      : null,
  })
  if (verification.outcome === 'blocked') {
    return NextResponse.json(
      { error: verification.message, code: verification.code },
      { status: 422 },
    )
  }
  const shipment: ClaimShipmentRecord | null =
    verification.outcome === 'recorded' ? verification.shipment : null

  // ── 8. Politique de retour ───────────────────────────────────────────────
  // Délai compté depuis la livraison relevée chez le transporteur, sinon depuis
  // les dates de la boutique. Le payload ML garde ces dernières (`daysToReturn`).
  const policyDays = returnDelayDays({ deliveredAt: shipment?.deliveredAt, orderDate, deliveryDate })
  const policyCheck = checkReturnPolicy(
    ctx.returnPolicy,
    {
      daysToReturn:    policyDays,
      // Ancien compte sans catégorie : pas de règle par catégorie.
      productCategory: categoryRules ? productCategory ?? undefined : undefined,
      claimType:       desiredResolution,
    },
    { categoryRules },
  )

  const policyFailure: PolicyFailure | null = policyCheck.ok
    ? null
    : { code: policyCheck.code, message: policyCheck.message, extra: policyCheck.extra }

  // Côté boutique, une violation *corrigeable* sort sans rien créer : le
  // réessai légitime sur le même order_id avec une autre résolution butterait
  // sinon sur la contrainte unique (vendorId, orderId). Les violations
  // définitives sont enregistrées — ce sont les exemples négatifs qui manquent
  // au dataset d'entraînement. Côté client final, tout est enregistré : la
  // demande est déposée, elle mérite une trace et une réponse motivée.
  if (isMerchant && policyFailure && !isPermanentPolicyViolation(policyFailure.code)) {
    return policy422(policyFailure)
  }

  // « Échange uniquement » avec une autre résolution : refusé sans rien créer,
  // y compris face au client final. Sa demande n'est jamais convertie en
  // échange à son insu ; il la corrige et renvoie, le jeton reste valable.
  if (policyFailure?.code === 'EXCHANGE_ONLY_CATEGORY') {
    return policy422(policyFailure)
  }

  const policyViolation = policyFailure
    ? { code: policyFailure.code, message: policyFailure.message, notify: !isMerchant }
    : null

  // ── 9. Payload ML + ingestion unifiée ────────────────────────────────────
  const mlPayload = buildMLPayload({
    customerId,
    shopName,
    productCategory,
    productPrice,
    productQuantity,
    orderTotal,
    paymentMethod,
    shippingMethod,
    shippingCost,
    customerGender,
    customerAge,
    customerWilaya,
    reason,
    daysToReturn,
    returnWindowDays: ctx.returnPolicy?.maxClaimDays ?? 14,
  })

  // `productName` et `reason` sont garantis non vides par le garde-fou de
  // l'étape 5 : seul le détail libre est conditionnel.
  const fullDescription = description
    ? `${productName} — Motif : ${reason} — Détails : ${description}`
    : `${productName} — Motif : ${reason}`

  const result = await ingestClaim({
    vendor:        { id: ctx.vendorId, companyName: ctx.vendor.companyName },
    apiKeyId:      ctx.apiKeyId ?? undefined,
    orderId,
    customerId,
    customerName:  customerName || customerEmail,
    customerEmail,
    customerPhone,
    productName,
    description:   fullDescription,
    type:          desiredResolution as 'EXCHANGE' | 'REFUND' | 'REPAIR',
    source:        ctx.source,
    ipAddress:     ip,
    orderDate,
    deliveryDate,
    dataConsentAt,
    dataTrainingConsentAt,
    customerPhoneVerified: ctx.prefill.customerPhoneVerified ?? null,
    prediction: {
      orderTotal,
      customerAge,
      orderAddress,
      productPrice,
      shippingCost,
      paymentMethod,
      customerGender,
      customerWilaya,
      shippingMethod,
      productCategory,
      productQuantity,
    },
    mlPayload,
    policyViolation,
    shipment,
  })

  if (!result.ok) {
    // Doublon sur une violation définitive : la réclamation refusée existe
    // déjà, l'appelant doit quand même recevoir sa raison métier.
    if (isMerchant && policyFailure) return policy422(policyFailure)
    if (result.scope === 'product') {
      return NextResponse.json(
        { error: 'Une réclamation existe déjà pour ce produit.', code: 'DUPLICATE_PRODUCT_CLAIM' },
        { status: 409 },
      )
    }
    return NextResponse.json(
      { error: 'Une demande de retour existe déjà pour cette commande.' },
      { status: 409 },
    )
  }

  // ── 10. Jeton consommé ────────────────────────────────────────────────────
  if (ctx.onAccepted) {
    await ctx.onAccepted().catch((e) =>
      log.error('return_submission.on_accepted_error', { err: String(e) }),
    )
  }

  log.info('return_submitted', {
    claimId:             result.claim.id,
    vendorId:            ctx.vendorId,
    orderId,
    reason,
    desiredResolution,
    customerPastReturns: result.customerPastReturns,
    fraudScore:          result.claim.fraudScore,
    source:              ctx.source,
    policyRejected:      result.claim.policyRejected,
    dataConsent:         consentGiven,
    trainingConsent:     trainingConsentGiven,
    ...(shipment ? { shipmentStatus: shipment.verificationStatus, shipmentFlags: shipment.flags } : {}),
    ip,
  })

  // ── 11. Réponse ──────────────────────────────────────────────────────────
  // Violation définitive côté boutique : enregistrée en base, mais la réponse
  // reste le 422 documenté, inchangé pour l'intégrateur.
  if (isMerchant && policyFailure) return policy422(policyFailure)

  // Bouton « Suivre sur Telegram » de l'écran de confirmation (formulaire
  // hébergé, ou formulaire de la boutique pour l'API) : lien à usage unique,
  // limité à CETTE réclamation (voir lib/telegram/links.ts). Toujours proposé,
  // même quand la décision est déjà prise (refus d'office, décision
  // automatique du modèle) : le client la reçoit en rejoignant le bot client.
  // Absent seulement si le bot client n'est pas configuré ou si la création
  // du lien échoue.
  const telegramUrl = await createClaimLinkUrl(result.claim.id).catch((e) => {
    log.error('return_submission.telegram_link_error', { err: e instanceof Error ? e.name : 'unknown' })
    return null
  })

  if (isMerchant) {
    return NextResponse.json(
      {
        success:               true,
        claim_id:              result.claim.id,
        status:                result.claim.status,
        customer_past_returns: result.customerPastReturns,
        message:               resultMessage(result.claim),
        ...(telegramUrl ? { telegramUrl } : {}),
      },
      { status: 201 },
    )
  }

  // Client final hors politique : la demande est bien enregistrée (201), mais
  // il doit comprendre qu'elle est refusée — pas « créée avec succès ».
  if (result.claim.policyRejected) {
    return NextResponse.json(
      {
        success:  true,
        claimId:  result.claim.id,
        rejected: true,
        code:     policyViolation?.code,
        message:  policyViolation?.message
          ?? "Votre demande a été enregistrée mais ne peut pas être acceptée : elle est hors de la politique de retour du vendeur.",
        ...(telegramUrl ? { telegramUrl } : {}),
      },
      { status: 201 },
    )
  }

  return NextResponse.json(
    {
      success: true,
      claimId: result.claim.id,
      message: 'Réclamation créée avec succès',
      ...(telegramUrl ? { telegramUrl } : {}),
    },
    { status: 201 },
  )
}

// ─────────────────────────────────────────────────────────────
// Refus de politique
// ─────────────────────────────────────────────────────────────

interface PolicyFailure {
  code:    string
  message: string
  extra?:  Record<string, unknown>
}

/** 422 documenté pour l'intégrateur : message métier, code, contexte. */
function policy422(failure: PolicyFailure): NextResponse {
  return NextResponse.json(
    { error: failure.message, code: failure.code, ...failure.extra },
    { status: 422 },
  )
}

/**
 * Catégorie du produit réclamé, selon les catégories du marchand :
 *   · une seule   → elle, d'office ; une autre valeur transmise est ignorée ;
 *   · plusieurs   → celle choisie dans le formulaire (champ obligatoire, dont
 *                   les options sont les catégories du marchand : la
 *                   validation du formulaire l'a déjà garanti) ;
 *   · aucune      → ancien compte : la valeur transmise, comme avant, mais
 *                   sans règle par catégorie.
 */
export function resolveProductCategory(
  vendorCategories: readonly string[] | null | undefined,
  submitted: string | null,
): { productCategory: string | null; categoryRules: boolean } {
  const owned = vendorCategoryList(vendorCategories)
  if (owned.length === 1) return { productCategory: owned[0], categoryRules: true }
  if (owned.length >= 2) {
    // Redondant avec la validation du formulaire, gardé par prudence : une
    // valeur étrangère au marchand ne porte jamais de règle.
    const chosen = owned.find((c) => c === submitted) ?? null
    return { productCategory: chosen, categoryRules: true }
  }
  return { productCategory: submitted, categoryRules: false }
}

function resultMessage(claim: { autoApproved: boolean; autoRejected: boolean }): string {
  if (claim.autoRejected) {
    return "Votre demande de retour a été refusée automatiquement par notre système d'analyse."
  }
  if (claim.autoApproved) {
    return 'Votre demande de retour a été enregistrée et approuvée automatiquement.'
  }
  return 'Votre demande de retour a été enregistrée.'
}
