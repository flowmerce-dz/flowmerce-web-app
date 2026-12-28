// Valide le token de session et retourne :
//   - les infos publiques du vendeur,
//   - la DÉFINITION du formulaire de retour (buildReturnForm) — exactement la
//     même que celle servie par GET /api/v1/return-form aux plateformes
//     externes : la page hébergée ne code plus aucun champ en dur,
//   - les données pré-remplies par la session (PII masquées) qui dispensent le
//     client de saisir les champs déjà connus.
import { NextRequest, NextResponse } from 'next/server'
import { prisma }           from '@/lib/prisma'
import { checkRateLimit }   from '@/lib/rate-limit'
import { buildReturnForm }  from '@/lib/services/return-form-builder'
import { customerPhoneRequired } from '@/lib/delivery/customer-phone'
import { hostedCarrierChoices, type CarrierChoice } from '@/lib/delivery/carrier-choice'
import { log }              from '@/lib/logger'
import { RETURN_SESSION_OWNER_INCLUDE, returnSessionOwner } from '@/lib/services/return-session-owner'

// ── Masquage PII ──────────────────────────────────────────────────────────
function maskEmail(email: string | null | undefined): string {
  if (!email) return ''
  const at = email.indexOf('@')
  if (at < 1) return '***'
  return `${email[0]}***@${email.slice(at + 1)}`
}

function maskPhone(phone: string | null | undefined): string {
  if (!phone) return ''
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 3) return '***'
  const visible = digits.slice(-2)
  return '*'.repeat(digits.length - 2) + visible
}

// ─────────────────────────────────────────────────────────────────────────
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params

  // ── 1. Rate-limit par IP (10 req/h) ──────────────────────────────────
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    req.headers.get('x-real-ip') ??
    'unknown'

  const allowed = await checkRateLimit(`vendor-info:${ip}`, 10, 60 * 60 * 1000)
  if (!allowed) {
    return NextResponse.json(
      { valid: false, error: 'Trop de requêtes. Réessayez dans 1 heure.' },
      { status: 429 }
    )
  }

  // ── 2. Charger la session ─────────────────────────────────────────────
  const session = await prisma.returnSession.findUnique({
    where:   { token },
    include: RETURN_SESSION_OWNER_INCLUDE,
  }).catch((e) => { log.error('vendor_info.db_error', { err: String(e) }); return null })

  if (!session) {
    return NextResponse.json(
      { valid: false, companyName: '', error: 'Lien de retour introuvable.' },
      { status: 403 }
    )
  }
  // Demande déjà déposée : ni formulaire ni données de commande. Le dépôt
  // reste refusé de son côté (409, lib/services/return-credentials.ts).
  if (session.usedAt) {
    return NextResponse.json(
      {
        valid:            false,
        alreadySubmitted: true,
        companyName:      '',
        error:            'Votre demande de retour a déjà été envoyée. La réponse vous est envoyée par e-mail.',
      },
      { status: 409 }
    )
  }
  if (session.expiresAt < new Date()) {
    return NextResponse.json(
      { valid: false, companyName: '', error: 'Ce lien de retour a expiré.' },
      { status: 403 }
    )
  }

  // Session par clé API (canal historique) ou ouverte par le portail public
  // sans compte (`merchantId`) : même contrôle du marchand.
  const owner = returnSessionOwner(session)
  if (!owner.ok) {
    return NextResponse.json(
      {
        valid:       false,
        companyName: '',
        error:       owner.reason === 'api_key_inactive'
          ? 'Cette clé API est désactivée.'
          : owner.reason === 'partner_suspended'
          ? 'Les demandes de retour en ligne ne sont pas disponibles pour cette boutique.'
          : "Ce compte vendeur n'est pas encore approuvé.",
      },
      { status: 403 }
    )
  }
  const vendor = owner.vendor

  // ── 3. Log d'accès (sans PII) ─────────────────────────────────────────
  log.info('vendor_info_accessed', {
    sessionId: session.id,
    vendorId:  owner.vendorId,
    ip,
  })

  // ── 4. Définition du formulaire + pré-remplissage ─────────────────────
  // `form` : même source de vérité que /api/v1/return-form (motifs et
  // résolutions déjà filtrés par la politique du vendeur).
  // `prefill` : valeurs connues de la session, indexées par id de champ du
  // formulaire. Elles sont affichées en lecture seule et ne sont jamais
  // redemandées ni resoumises — le serveur les relit depuis la session.
  // Téléphone obligatoire si le transporteur du marchand l'exige (Yalidine) :
  // le dépôt le refuserait sinon. Base en panne : champ facultatif, le dépôt
  // fait de toute façon le contrôle.
  const phoneRequired = await customerPhoneRequired(owner.vendorId).catch((e) => {
    log.error('vendor_info.phone_rule_error', { err: String(e) })
    return false
  })
  const form = buildReturnForm(vendor, vendor.returnPolicy, { customerPhoneRequired: phoneRequired })

  // « Société de livraison », facultative : à part, HORS de `form` (la
  // définition reste celle de /api/v1/return-form). Proposée à partir de deux
  // transporteurs, et jamais sur une session ouverte par le portail sans
  // compte : son colis est déjà identifié. Base en panne : pas de liste, la
  // recherche interroge de toute façon tous les transporteurs.
  const deliveryCarriers: CarrierChoice[] = session.deliveryProvider
    ? []
    : await hostedCarrierChoices(owner.vendorId).catch((e) => {
        log.error('vendor_info.carrier_choices_error', { err: e instanceof Error ? e.name : 'unknown' })
        return []
      })

  const prefill: Record<string, string> = {
    order_id:       session.orderId,
    customer_name:  session.customerName,
    customer_email: maskEmail(session.customerEmail),
    customer_phone: maskPhone(session.customerPhone),
    product_name:   session.productName,
    order_date:     session.orderDate,
  }
  if (session.customerId)     prefill.customer_id     = session.customerId
  if (session.customerWilaya) prefill.customer_wilaya = session.customerWilaya
  if (session.paymentMethod)  prefill.payment_method  = session.paymentMethod
  if (session.shippingMethod) prefill.shipping_method = session.shippingMethod
  if (session.shippingCost != null) prefill.shipping_cost = String(session.shippingCost)

  // Les champs vides ne sont pas considérés comme pré-remplis : le client
  // devra les saisir s'ils sont requis par le formulaire.
  for (const [key, value] of Object.entries(prefill)) {
    if (!value) delete prefill[key]
  }

  // ── 5. Réponse ────────────────────────────────────────────────────────
  return NextResponse.json(
    {
      valid:           true,
      companyName:     vendor.companyName,
      acceptedTypes:   vendor.returnPolicy?.acceptedTypes   ?? ['EXCHANGE', 'REFUND', 'REPAIR'],
      acceptedReasons: vendor.returnPolicy?.acceptedReturnReasons ?? [],
      form,
      prefill,
      // Absent avec moins de deux transporteurs ou pour une session du portail.
      ...(deliveryCarriers.length >= 2 ? { deliveryCarriers } : {}),
      // session pre-fill — PII masquées (conservé pour compatibilité)
      orderId:         session.orderId,
      customerEmail:   maskEmail(session.customerEmail),
      customerName:    session.customerName,
      customerPhone:   maskPhone(session.customerPhone),
      productName:     session.productName,
      orderDate:       session.orderDate,
      shopName:        session.shopName,
    },
    { status: 200 }
  )
}
