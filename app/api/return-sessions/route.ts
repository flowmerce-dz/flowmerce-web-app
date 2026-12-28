// app/api/return-sessions/route.ts — Flowmerce
//
// Crée une session de retour pré-remplie et retourne un token + URL hébergée.
// Tout partenaire e-commerce peut appeler cet endpoint avec sa clé API vendeur
// pour générer le lien à afficher au client sur une commande livrée.
//
// POST /api/return-sessions
// Authorization: Bearer <api_key>
//
// Body:
// {
//   "order_id":       "CMD-123",          // obligatoire
//   "customer_email": "client@ex.com",    // obligatoire
//   "customer_name":  "Ahmed Benali",     // obligatoire
//   "product_name":   "Nike Air Max",     // obligatoire
//   "product_sku":    "NK-AM90-42",       // optionnel  retrouve le produit dans le colis du transporteur
//   "customer_phone": "0555123456",       // optionnel
//   "customer_id":     "CUST-1024",        // optionnel  id client côté boutique
//   "customer_wilaya": "Alger",            // optionnel  pré-remplit le formulaire
//   "customer_age":    34,                 // optionnel  jamais demandé au client
//   "customer_birth_date": "1992-05-14",   // optionnel  âge dérivé, prime sur customer_age
//   "customer_gender": "Male",             // optionnel  jamais demandé au client
//   "payment_method":  "Cash on Delivery", // optionnel  pré-remplit le formulaire
//   "shipping_method": "Livraison à domicile", // optionnel  pré-remplit le formulaire
//   "shipping_cost":   500,                // optionnel  DA, pré-remplit le formulaire
//   "order_date":     "2026-04-15",       // optionnel  ISO-8601
//   "delivery_date":  "2026-04-20T09:15:00Z", // optionnel  ISO-8601, départ du délai de retour (sinon : order_date)
//   "shop_name":      "Ma Boutique",      // optionnel
//   "expires_in":     72                  // optionnel  heures (défaut : 72)
// }
//
// Les champs pré-remplis ne sont plus demandés au client sur la page hébergée :
// ils sont affichés en récapitulatif et font foi à la soumission.
//
// Réponse 201:
// {
//   "token":      "ret_xxxxxxxxxxx",
//   "url":        "https://www.flowmerce-dz.com/return/ret_xxxxxxxxxxx",
//   "expires_at": "2026-05-07T18:00:00.000Z"
// }

import { NextRequest, NextResponse } from 'next/server'
import { prisma }           from '@/lib/prisma'
import { env }              from '@/lib/env'
import { validateApiKey }   from '@/lib/api-key-auth'
import { PAYMENT_METHODS }  from '@/lib/constants'
import { computeAgeFromBirthDate, MAX_CUSTOMER_AGE, parseOrderDate, daysSinceDelivery } from '@/lib/utils'
import { log }              from '@/lib/logger'
import { randomBytes }      from 'node:crypto'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HTML_RE  = /<[^>]*>/

const BASE_URL = env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')

function generateToken(): string {
  return 'ret_' + randomBytes(24).toString('base64url')
}

function dateError(field: string, reason: 'invalid' | 'future') {
  return NextResponse.json(
    {
      error: reason === 'future'
        ? `${field} ne peut pas être dans le futur`
        : `${field} invalide (date ISO-8601 attendue)`,
    },
    { status: 400 },
  )
}

export async function POST(req: NextRequest) {
  // ── 1. Authentification par clé API ────────────────────────────────────
  const rawKey =
    req.headers.get('authorization')?.replace(/^Bearer\s+/, '') ??
    req.headers.get('x-api-key') ??
    null

  const auth = await validateApiKey(rawKey)
  if (!auth.ok) return auth.response

  const { keyRecord } = auth
  const vendor = keyRecord.vendor

  // ── 2. Parse + validation ───────────────────────────────────────────────
  let body: Record<string, unknown>
  try { body = await req.json() }
  catch { return NextResponse.json({ error: 'Corps JSON invalide' }, { status: 400 }) }

  const str    = (k: string) => String(body[k] ?? '').trim()
  const numPos = (k: string) => { const n = Number(body[k]); return Number.isFinite(n) && n > 0 ? n : null }
  const numGe0 = (k: string) => { const n = Number(body[k]); return body[k] != null && body[k] !== '' && Number.isFinite(n) && n >= 0 ? n : null }
  const intPos = (k: string) => { const n = parseInt(String(body[k]), 10); return Number.isFinite(n) && n > 0 ? n : null }

  const orderId         = str('order_id')
  const customerEmail   = str('customer_email').toLowerCase()
  const customerName    = str('customer_name')
  const productName     = str('product_name')
  const productSku      = str('product_sku')
  const customerPhone   = str('customer_phone')
  const customerId      = str('customer_id')
  const customerWilaya  = str('customer_wilaya')
  // Profil client : connu de la boutique, jamais demandé sur la page de retour.
  // Ce sont des features du modèle (Customer_Age / Customer_Gender) — sans eux,
  // l'ingestion retombe sur ses valeurs de repli ('Unknown' / 30).
  // Seul l'âge est stocké : la date de naissance n'a aucun consommateur en aval
  // et ce serait une donnée personnelle conservée pour rien.
  const birthDate       = str('customer_birth_date')
  const customerAge     = birthDate ? computeAgeFromBirthDate(birthDate) : intPos('customer_age')
  const customerGender  = str('customer_gender')
  const paymentMethod   = str('payment_method')
  const shippingMethod  = str('shipping_method')
  const shippingCost    = numGe0('shipping_cost')
  const orderDate       = str('order_date')
  const shopName        = str('shop_name') || vendor.companyName
  const productPrice    = numPos('product_price')
  const productQuantity = intPos('product_quantity') ?? intPos('order_quantity')
  const orderTotal      = numPos('order_total')
  const expiresIn       = Math.min(Math.max(Number(body.expires_in) || 72, 1), 720) // 1h–30j

  // Champs obligatoires
  if (!orderId)       return NextResponse.json({ error: 'order_id est obligatoire' },       { status: 400 })
  if (!customerEmail) return NextResponse.json({ error: 'customer_email est obligatoire' }, { status: 400 })
  if (!customerName)  return NextResponse.json({ error: 'customer_name est obligatoire' },  { status: 400 })
  if (!productName)   return NextResponse.json({ error: 'product_name est obligatoire' },   { status: 400 })

  // Validation format
  if (!EMAIL_RE.test(customerEmail) || customerEmail.length > 254)
    return NextResponse.json({ error: 'Format email invalide' }, { status: 400 })
  if (orderId.length > 200 || customerName.length > 200 || productName.length > 500)
    return NextResponse.json({ error: 'Champ trop long' }, { status: 400 })
  if (customerId.length > 100 || customerWilaya.length > 100 || shippingMethod.length > 100)
    return NextResponse.json({ error: 'Champ trop long' }, { status: 400 })
  if (customerGender.length > 50 || productSku.length > 200)
    return NextResponse.json({ error: 'Champ trop long' }, { status: 400 })
  if (HTML_RE.test(customerName) || HTML_RE.test(productName) || HTML_RE.test(shopName) ||
      HTML_RE.test(customerId)   || HTML_RE.test(customerWilaya) || HTML_RE.test(shippingMethod) ||
      HTML_RE.test(customerGender) || HTML_RE.test(productSku))
    return NextResponse.json({ error: 'Contenu HTML non autorisé' }, { status: 400 })
  // Borne l'âge : au-delà, la valeur est une erreur d'intégration et fausserait
  // la feature Customer_Age plutôt que de l'enrichir. On échoue explicitement
  // au lieu d'ignorer en silence — sinon la boutique croit avoir transmis
  // l'information alors que le claim repart avec le repli 30.
  if (birthDate && customerAge === null)
    return NextResponse.json(
      { error: `customer_birth_date invalide (date ISO-8601 passée attendue, âge obtenu entre 1 et ${MAX_CUSTOMER_AGE})` },
      { status: 400 },
    )
  if (!birthDate && body.customer_age != null && body.customer_age !== '' &&
      (customerAge === null || customerAge > MAX_CUSTOMER_AGE))
    return NextResponse.json(
      { error: `customer_age invalide (entier attendu entre 1 et ${MAX_CUSTOMER_AGE})` },
      { status: 400 },
    )
  if (paymentMethod && !(PAYMENT_METHODS as readonly string[]).includes(paymentMethod))
    return NextResponse.json(
      { error: `payment_method invalide (valeurs acceptées : ${PAYMENT_METHODS.join(', ')})` },
      { status: 400 },
    )

  // Une date dans le futur est une erreur d'intégration : refusée, sinon elle
  // produit un Days_to_Return de 0 inventé dans le dataset ML.
  const parsedOrderDate = parseOrderDate(orderDate)
  if (!parsedOrderDate.ok) return dateError('order_date', parsedOrderDate.reason)
  const parsedDeliveryDate = parseOrderDate(str('delivery_date'))
  if (!parsedDeliveryDate.ok) return dateError('delivery_date', parsedDeliveryDate.reason)

  // Le dépassement du délai de retour ne bloque PLUS la création du lien : la
  // page hébergée s'ouvre normalement et le client peut déposer sa demande.
  // C'est /api/return/[token] qui tranche à la soumission — la réclamation est
  // enregistrée refusée, invisible du vendeur, mais exportable vers le dataset.
  // Refuser ici privait le modèle de tous ses exemples hors délai.
  const maxDays     = vendor.returnPolicy?.maxClaimDays ?? 14
  const daysSince   = daysSinceDelivery(parsedOrderDate.date, parsedDeliveryDate.date)
  const outOfWindow = daysSince > maxDays
  if (outOfWindow) {
    log.info('return_session_out_of_window', {
      vendorId: vendor.id,
      orderId,
      maxDays,
      daysSince,
    })
  }

  // ── 3. Générer token + session ──────────────────────────────────────────
  const token     = generateToken()
  const expiresAt = new Date(Date.now() + expiresIn * 60 * 60 * 1000)

  const created = await prisma.returnSession.create({
    data: {
      token,
      vendorId:      keyRecord.id,
      orderId,
      customerId:      customerId || null,
      customerEmail,
      customerName,
      customerPhone:   customerPhone || '',
      customerWilaya:  customerWilaya || null,
      customerAge,
      customerGender:  customerGender || null,
      paymentMethod:   paymentMethod || null,
      shippingMethod:  shippingMethod || null,
      shippingCost,
      productName,
      productSku:      productSku || null,
      orderDate:       orderDate || '',
      deliveryDate:    parsedDeliveryDate.date,
      shopName,
      productPrice,
      productQuantity,
      orderTotal,
      expiresAt,
    },
  })

  // Mettre à jour lastUsedAt de la clé
  await prisma.apiKey.update({
    where: { id: keyRecord.id },
    data:  { lastUsedAt: new Date() },
  }).catch(() => null)

  // Jamais le jeton : il vaut autorisation de déposer une réclamation.
  log.info('return_session_created', { sessionId: created?.id, vendorId: vendor.id, orderId })

  return NextResponse.json(
    {
      token,
      url:        `${BASE_URL}/return/${token}`,
      expires_at: expiresAt.toISOString(),
      // La boutique sait ainsi que la demande sera refusée d'office à la
      // soumission, sans avoir à recalculer le délai de son côté.
      out_of_window: outOfWindow,
    },
    { status: 201 }
  )
}