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
// Les règles sont dans lib/services/refusal-report.ts, partagées avec la page
// /dashboard/refusals. Ici : la clé, le corps JSON et la réponse de l'API.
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
import { parseRefusalReason } from '@/lib/refusal-rules'
import { MAX_ORDER_ID, submitRefusal, type RefusalRejection } from '@/lib/services/refusal-report'

/** Commandes par lecture (GET) : une page de liste d'une app. */
const MAX_ORDER_IDS = 50

const REJECTIONS: Record<RefusalRejection, { status: number; error: string }> = {
  ORDER_REQUIRED:       { status: 422, error: 'order_id requis' },
  ORDER_TOO_LONG:       { status: 422, error: `order_id trop long (${MAX_ORDER_ID} caractères au plus)` },
  CONTACT_REQUIRED:     { status: 422, error: 'customer_email ou customer_phone requis' },
  EMAIL_INVALID:        { status: 422, error: 'Email invalide' },
  PARCEL_NOT_CONFIRMED: { status: 422, error: 'parcel_confirmed doit valoir true : confirmez que le colis est arrivé au stop desk ou vous est revenu.' },
  EMAIL_MISMATCH:       { status: 422, error: 'customer_email ne correspond pas à la commande référencée' },
  PHONE_MISMATCH:       { status: 422, error: 'customer_phone ne correspond pas à la commande référencée' },
  QUOTA_EXCEEDED:       { status: 429, error: 'Quota de signalements atteint. Réessayez plus tard.' },
  // Jamais rendu ici : un rejeu est accepté (200, alreadyReported).
  ALREADY_REPORTED:     { status: 409, error: 'Commande déjà signalée' },
}
const UNREACHABLE_NOT_CONFIRMED = 'parcel_confirmed doit valoir true : confirmez que le colis vous est revenu.'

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

  const reason = parseRefusalReason(body.refusal_reason)

  // 3. Validation, contrôle de la commande, quota, enregistrement
  const outcome = await submitRefusal(
    { vendorId, partnerAppId, partnerApp },
    {
      orderId:         body.order_id ? String(body.order_id).trim() : undefined,
      customerEmail:   body.customer_email ? String(body.customer_email).trim().toLowerCase() : undefined,
      customerPhone:   body.customer_phone ? String(body.customer_phone).trim() : undefined,
      reason,
      parcelConfirmed: body.parcel_confirmed === true,
      sharingConsent:  body.sharing_consent === true,
    },
  )

  if (!outcome.ok) {
    const { status, error } = REJECTIONS[outcome.code]
    return NextResponse.json(
      { error: outcome.code === 'PARCEL_NOT_CONFIRMED' && reason === 'UNREACHABLE' ? UNREACHABLE_NOT_CONFIRMED : error },
      { status },
    )
  }
  const { verified, report: result } = outcome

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
