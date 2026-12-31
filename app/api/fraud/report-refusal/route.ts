// POST /api/fraud/report-refusal
//
// Signale un refus de livraison pour un client donné.
//
// Un refus à la livraison arrive AVANT toute réclamation : le colis est parti,
// le client l'a refusé au seuil de sa porte, il n'y a ni retour ouvert ni
// litige. Exiger une trace préalable (Claim ou ReturnSession) rendait donc
// l'endpoint inutilisable dans le seul cas où il sert — le vendeur devait
// fabriquer une réclamation pour pouvoir signaler. La trace est désormais un
// bonus de confiance, plus une condition d'accès.
//
// Sécurité anti-empoisonnement :
//   1. Auth via clé API → on connaît le vendorId signalant ; un signalement
//      est toujours imputable.
//   2. orderId obligatoire. Si une trace (Claim ou ReturnSession) existe chez
//      ce vendeur pour cette commande, le signalement est « vérifié » et
//      l'email/téléphone fourni doit correspondre à celui de chaque trace. Le
//      refus est rattaché à toutes les réclamations de la commande (claimIds).
//   3. Tout nouveau signalement compte : quota de MAX_REPORTS commandes par
//      vendeur et par fenêtre — un vendeur ne peut pas déverser des centaines de
//      faux refus. Un lien de retour ou une réclamation n'en dispense pas : le
//      vendeur peut les créer lui-même, pour le client de son choix. Une app de
//      plateforme (clé partenaire) a son propre quota, plus large : le vendeur ne
//      voit pas sa clé, et elle lit la commande et son client chez la plateforme.
//      Une plateforme publique (extension WooCommerce) est entre les deux : la clé
//      est sur le serveur du vendeur, qui peut s'en servir, mais il peut traiter en
//      un jour les retours de toute une semaine.
//   4. Insertion idempotente (unique vendorId+orderId) — pas de spam sur une
//      même commande.
//   5. Le score plafonne un signalant isolé : il faut la confirmation d'autres
//      marchands pour dépasser (cf. fraud-score.ts).
//   6. Un refus n'agit chez les autres boutiques qu'avec l'accord du client.
//
// Auth : x-api-key du vendeur (ou Authorization: Bearer)
// Body : { customer_email?, customer_phone?, order_id,
//          refusal_reason?, parcel_confirmed?, sharing_consent? }
// Règles :
//   - customer_email OU customer_phone obligatoire ;
//   - refusal_reason est un code de lib/refusal-rules.ts, avec
//     parcel_confirmed = true : le marchand déclare que le colis est arrivé au
//     stop desk ou lui est revenu (revenu, pour UNREACHABLE) ;
//   - refusal_reason absent ou inconnu (applications pas encore à jour) :
//     accepté, « non précisé », sans effet sur le score, jamais partagé. Le
//     texte reçu n'est pas enregistré.
//
// GET  ?order_id=…   : parmi ces commandes, celles déjà signalées par ce vendeur
// POST …/cancel      : annulation d'un signalement fait par erreur (cancel/route.ts)
//
// Rien ici ne dépend d'une plateforme : les apps YouCan, Shopify et les suivantes
// passent par ces trois appels, avec la clé de leur vendeur.

import { NextRequest, NextResponse } from 'next/server'
import { prisma }           from '@/lib/prisma'
import { validateApiKey }   from '@/lib/api-key-auth'
import { reportRefusal }    from '@/lib/fraud-score'
import { phoneIdentity }    from '@/lib/phone'
import { parseRefusalReason } from '@/lib/refusal-rules'
import { isPublicPlatform } from '@/lib/partners/public-platform'
import { checkRateLimit }   from '@/lib/rate-limit'
import { log }              from '@/lib/logger'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Quota des nouveaux signalements, par vendeur. Dimensionné pour couvrir
// largement les refus réels d'une boutique sur 24 h tout en rendant coûteuse
// la fabrication en masse.
const MAX_REPORTS         = 30
const MAX_REPORTS_PUBLIC  = 100
const MAX_REPORTS_PARTNER = 200
const REPORTS_WINDOW      = 24 * 60 * 60 * 1000

/** Longueur d'order_id acceptée, comme POST /api/return-sessions. */
const MAX_ORDER_ID  = 200
/** Commandes par lecture (GET) : une page de liste d'une app. */
const MAX_ORDER_IDS = 50

export async function POST(req: NextRequest) {
  // 1. Auth — on récupère le vendorId signalant
  const rawKey =
    req.headers.get('x-api-key') ||
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    null

  const auth = await validateApiKey(rawKey)
  if (!auth.ok) return auth.response
  const { vendorId, partnerAppId, partnerApp } = auth.keyRecord

  // 2. Body
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body JSON invalide' }, { status: 400 })
  }

  const customerEmail = body.customer_email
    ? String(body.customer_email).trim().toLowerCase()
    : undefined
  const customerPhone = body.customer_phone
    ? String(body.customer_phone).trim()
    : undefined
  const orderId       = body.order_id ? String(body.order_id).trim() : undefined
  const reason        = parseRefusalReason(body.refusal_reason)

  // 3. Validation
  if (!orderId) {
    return NextResponse.json({ error: 'order_id requis' }, { status: 422 })
  }
  if (orderId.length > MAX_ORDER_ID) {
    return NextResponse.json(
      { error: `order_id trop long (${MAX_ORDER_ID} caractères au plus)` },
      { status: 422 },
    )
  }
  if (!customerEmail && !customerPhone) {
    return NextResponse.json(
      { error: 'customer_email ou customer_phone requis' },
      { status: 422 },
    )
  }
  if (customerEmail && !EMAIL_RE.test(customerEmail)) {
    return NextResponse.json({ error: 'Email invalide' }, { status: 422 })
  }
  if (reason && body.parcel_confirmed !== true) {
    return NextResponse.json(
      {
        error: reason === 'UNREACHABLE'
          ? 'parcel_confirmed doit valoir true : confirmez que le colis vous est revenu.'
          : 'parcel_confirmed doit valoir true : confirmez que le colis est arrivé au stop desk ou vous est revenu.',
      },
      { status: 422 },
    )
  }

  // 4. Recherche d'une trace de la commande chez ce vendeur.
  //    Sa présence ne conditionne plus l'acceptation : elle qualifie le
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

  const claim    = claims[0] ?? null
  const verified = Boolean(claim || returnSession)

  // 5. Trace présente : l'identifiant fourni doit correspondre à celui de
  //    CHAQUE trace de la commande qui en porte un — toutes ses réclamations et
  //    sa session de retour (anti-fishing par email arbitraire).
  const traces = [...claims, ...(returnSession ? [returnSession] : [])]
  const emailMismatch = !!customerEmail && traces.some(
    (t) => !!t.customerEmail && t.customerEmail.toLowerCase() !== customerEmail,
  )
  const phoneMismatch = !!customerPhone && traces.some(
    (t) => !!t.customerPhone && phoneIdentity(t.customerPhone) !== phoneIdentity(customerPhone),
  )
  const knownEmail = claim?.customerEmail ?? returnSession?.customerEmail ?? null
  const knownPhone = claim?.customerPhone ?? returnSession?.customerPhone ?? null

  if (emailMismatch) {
    return NextResponse.json(
      { error: "customer_email ne correspond pas à la commande référencée" },
      { status: 422 },
    )
  }
  if (phoneMismatch) {
    return NextResponse.json(
      { error: "customer_phone ne correspond pas à la commande référencée" },
      { status: 422 },
    )
  }

  // 6. Quota par vendeur, pour toute commande pas encore signalée : une trace n'en
  //    dispense pas (voir l'en-tête). Un rejeu à l'identique reste gratuit, sinon un
  //    client qui reclique brûlerait le quota du vendeur.
  const existing = await prisma.refusalReport.findUnique({
    where:  { vendorId_orderId: { vendorId, orderId } },
    select: { id: true },
  })

  if (!existing) {
    const platformQuota = isPublicPlatform(partnerApp?.redirectUris) ? MAX_REPORTS_PUBLIC : MAX_REPORTS_PARTNER
    const allowed = await checkRateLimit(
      partnerAppId ? `refusal:${vendorId}:${partnerAppId}` : `refusal:${vendorId}`,
      partnerAppId ? platformQuota : MAX_REPORTS,
      REPORTS_WINDOW,
    )
    if (!allowed) {
      log.warn('report-refusal.quota_exceeded', { vendorId, orderId })
      return NextResponse.json(
        { error: 'Quota de signalements atteint. Réessayez plus tard.' },
        { status: 429 },
      )
    }
  }

  // 7. Insertion, puis score vu par ce vendeur (idempotent sur vendorId+orderId)
  const result = await reportRefusal({
    vendorId,
    customerEmail: customerEmail ?? knownEmail ?? undefined,
    customerPhone: customerPhone ?? knownPhone ?? undefined,
    orderId,
    claimId:  claim?.id,
    claimIds: claims.map((c) => c.id),
    reasonCode:     reason ?? 'UNSPECIFIED',
    sharingConsent: reason !== null && body.sharing_consent === true,
  })

  return NextResponse.json(
    {
      ok:               true,
      verified,
      alreadyReported:  result.alreadyReported,
      reportedAt:       result.reportedAt.toISOString(),
      newFraudScore:    result.newFraudScore,
      distinctVendors:  result.distinctVendors,
      totalRefusals:    result.totalRefusals,
    },
    { status: 200 },
  )
}

// Signalements déjà faits par ce vendeur, parmi les commandes demandées. Une app
// n'a donc rien à garder chez elle : l'état survit à sa réinstallation. Ne dit
// rien des autres vendeurs ni du score du client.
export async function GET(req: NextRequest) {
  const rawKey =
    req.headers.get('x-api-key') ||
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    null

  const auth = await validateApiKey(rawKey)
  if (!auth.ok) return auth.response
  const { vendorId } = auth.keyRecord

  const orderIds = [...new Set(
    req.nextUrl.searchParams.getAll('order_id').map((id) => id.trim()).filter(Boolean),
  )]

  if (orderIds.length === 0) {
    return NextResponse.json({ error: 'order_id requis' }, { status: 422 })
  }
  if (orderIds.length > MAX_ORDER_IDS || orderIds.some((id) => id.length > MAX_ORDER_ID)) {
    return NextResponse.json(
      { error: `${MAX_ORDER_IDS} order_id au plus, de ${MAX_ORDER_ID} caractères au plus` },
      { status: 422 },
    )
  }

  const reports = await prisma.refusalReport.findMany({
    where:   { vendorId, orderId: { in: orderIds } },
    select:  { orderId: true, reasonCode: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })

  return NextResponse.json({
    ok:      true,
    reports: reports.map((r) => ({
      orderId:       r.orderId,
      reportedAt:    r.createdAt.toISOString(),
      // null : non précisé.
      refusalReason: r.reasonCode === 'UNSPECIFIED' ? null : r.reasonCode,
    })),
  })
}
