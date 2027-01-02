// lib/services/public-return.ts — Flowmerce
//
// Portail de retour sans compte : `/r/<publicSlug>`. Serveur uniquement.
//
// Un client final qui n'a ni compte ni lien de retour retrouve son colis avec
// son n° de suivi et son téléphone, choisit le produit à retourner, puis
// arrive sur le formulaire de retour existant (`/return/<token>`), qui
// recueille le motif et la résolution et soumet par le canal habituel
// (lib/services/return-submission.ts, protection contre les doublons et suivi
// Telegram inchangés).
//
// Deux étapes :
//
//   1. `lookupPortalParcel` — n° de suivi + téléphone + email.
//        · marchand trouvé par son slug, APPROVED (même contrôle que le canal
//          par session, lib/services/return-session-owner.ts) ;
//        · limites de tentatives (checkRateLimit) par IP et par n° de suivi,
//          AVANT tout appel à un transporteur ;
//        · colis cherché en direct chez TOUS les transporteurs actifs de CE
//          marchand capables de lire un colis par son n° de suivi
//          (`findShipmentByTracking` : Yalidine, Guepex, Ecotrack, NOEST,
//          MDM, ZR Express, Zimou, E-com Delivery, Maystro), en parallèle,
//          10 s au total (lib/delivery/carrier-search).
//          Société indiquée par le client (facultative, validée contre ces
//          transporteurs) : interrogée d'abord, 5 s au plus ; les autres
//          seulement si elle ne donne pas un colis livré au bon téléphone.
//          Les identifiants utilisés sont ceux du marchand : un colis d'un
//          autre marchand est introuvable. Une recherche compte pour UNE
//          tentative, quel que soit le nombre de transporteurs ;
//        · téléphone comparé (9 derniers chiffres : espaces, +213 et 0 de tête
//          indifférents). Transporteur qui ne le fournit pas (Yalidine,
//          Guepex masquent le téléphone) : demande acceptée, « téléphone non
//          vérifié ». Même n° chez plusieurs transporteurs : celui dont le
//          téléphone correspond, puis celui dont le téléphone est masqué ;
//          téléphones tous lisibles et différents : réponse générique ;
//        · seuls les colis livrés sont éligibles ;
//        · réponse : les NOMS des produits du colis, rien d'autre, et une
//          sélection chiffrée (AES-256-GCM, liée au marchand, 15 minutes) qui
//          porte le colis retrouvé jusqu'à l'étape 2 sans faire confiance au
//          navigateur.
//
//   2. `startPortalReturn` — produit choisi → session de retour (`ret_…`)
//      liée directement au marchand (`merchantId`, aucune clé API),
//      pré-remplie avec le n° de commande du colis, l'email, le téléphone et
//      le produit.
//
// Message unique (`PORTAL_MESSAGES.NOT_FOUND`) quand le suivi est inconnu,
// appartient à un autre marchand ou que le téléphone ne correspond pas : la
// réponse ne permet pas de deviner quels n° de suivi existent.
//
// Données personnelles : les téléphones renvoyés par le transporteur ne
// servent qu'à la comparaison ; ni eux, ni le nom, l'adresse ou le prix du
// colis ne sont renvoyés, conservés ou journalisés. Les journaux ne portent ni
// n° de suivi, ni téléphone, ni email.

import { randomBytes } from 'node:crypto'
import type { DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'
import { log } from '@/lib/logger'
import { decrypt, encrypt } from '@/lib/crypto/encryption'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { getActiveDeliveryCredentials } from '@/lib/delivery/credentials'
import { DELIVERY_PROVIDER_KEYS } from '@/lib/delivery/providers'
import { isUsableCustomerPhone, phoneKey, phoneMatches } from '@/lib/delivery/claim-verification'
import { searchCarriers, validCarrierHint } from '@/lib/delivery/carrier-search'
import type { TrackedShipment, TrackedShipmentLookup } from '@/lib/delivery/types'
import { isPublicSlugShape } from '@/lib/services/public-slug'

// ─────────────────────────────────────────────────────────────
// Réglages
// ─────────────────────────────────────────────────────────────

/** Recherches par IP : 10 par heure. */
export const PORTAL_IP_LIMIT       = { max: 10, windowMs: 60 * 60 * 1000 } as const
/** Recherches par n° de suivi, tous marchands confondus : 5 par heure. */
export const PORTAL_TRACKING_LIMIT = { max: 5,  windowMs: 60 * 60 * 1000 } as const
/** Ouvertures de session par IP : 10 par heure. */
export const PORTAL_START_LIMIT    = { max: 10, windowMs: 60 * 60 * 1000 } as const
/** Durée de validité de la sélection entre les deux étapes. */
export const SELECTION_TTL_MS      = 15 * 60 * 1000
/** Durée de validité de la session de retour ouverte par le portail (comme POST /api/return-sessions). */
export const PORTAL_SESSION_TTL_MS = 72 * 60 * 60 * 1000

const EMAIL_RE    = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TRACKING_RE = /^[A-Za-z0-9._-]{4,64}$/
const MAX_PHONE_DIGITS  = 15
const MAX_PRODUCT_NAME  = 300
const MAX_ORDER_ID      = 200

export const PORTAL_MESSAGES = {
  NOT_FOUND:     'Nous n’avons pas retrouvé de colis livré avec ce numéro de suivi et ce téléphone. Vérifiez votre saisie, ou contactez la boutique.',
  NOT_DELIVERED: 'Ce colis n’est pas encore indiqué comme livré. Vous pourrez faire votre demande de retour une fois la livraison confirmée.',
  RATE_LIMITED:  'Trop de tentatives. Réessayez dans une heure.',
  UNAVAILABLE:   'La recherche est momentanément indisponible. Réessayez dans quelques minutes.',
  EXPIRED:       'Votre recherche a expiré. Recommencez avec votre numéro de suivi.',
  CLOSED:        'Les demandes de retour en ligne ne sont pas disponibles pour cette boutique. Contactez-la directement.',
  INVALID:       'Vérifiez les champs signalés.',
} as const

// ─────────────────────────────────────────────────────────────
// Marchand du portail
// ─────────────────────────────────────────────────────────────

export type PortalVendor =
  | { status: 'not_found' }
  /** Compte non approuvé, ou aucun transporteur capable de retrouver un colis. */
  | { status: 'closed'; companyName: string }
  | { status: 'open'; vendorId: string; companyName: string; providers: DeliveryProvider[] }

/** Transporteurs actifs du marchand qui savent lire un colis par son n° de suivi, ordre du catalogue. */
async function portalProviders(vendorId: string): Promise<DeliveryProvider[]> {
  const rows = await prisma.deliveryIntegration.findMany({
    where:  { vendorId, isActive: true },
    select: { provider: true },
  })
  const active = new Set(rows.map((r) => r.provider))
  return DELIVERY_PROVIDER_KEYS.filter((p) => active.has(p) && !!DELIVERY_ADAPTERS[p].findShipmentByTracking)
}

/**
 * Marchand désigné par le slug de l'URL. Slug inconnu ou mal formé :
 * not_found (404). Même contrôle que le canal par session : le compte doit
 * être APPROVED (en attente, documents demandés, refusé ou suspendu : closed).
 */
export async function findPortalVendor(slug: string): Promise<PortalVendor> {
  if (!isPublicSlugShape(slug)) return { status: 'not_found' }
  const vendor = await prisma.vendor.findUnique({
    where:  { publicSlug: slug },
    select: { id: true, companyName: true, status: true },
  })
  if (!vendor) return { status: 'not_found' }
  if (vendor.status !== 'APPROVED') return { status: 'closed', companyName: vendor.companyName }
  const providers = await portalProviders(vendor.id)
  if (providers.length === 0) return { status: 'closed', companyName: vendor.companyName }
  return { status: 'open', vendorId: vendor.id, companyName: vendor.companyName, providers }
}

// ─────────────────────────────────────────────────────────────
// Étape 1 — recherche du colis
// ─────────────────────────────────────────────────────────────

export interface PortalLookupInput {
  slug:           string
  trackingNumber: string
  phone:          string
  email:          string
  ip:             string
  /**
   * Société de livraison indiquée par le client, facultative et non fiable :
   * retenue seulement si c'est l'un des transporteurs interrogés pour ce
   * marchand, sinon ignorée sans erreur. Jamais bloquante.
   */
  carrier?:       string | null
}

export type PortalFieldErrors = Partial<Record<'trackingNumber' | 'phone' | 'email', string>>

export type PortalLookupResult =
  | {
      ok:        true
      /** Sélection chiffrée, à renvoyer telle quelle à l'étape 2. */
      selection: string
      /** Noms des produits du colis, rien d'autre. */
      products:  string[]
    }
  | {
      ok:           false
      code:         'VENDOR_NOT_FOUND' | 'CLOSED' | 'INVALID' | 'RATE_LIMITED' | 'NOT_FOUND' | 'NOT_DELIVERED' | 'UNAVAILABLE'
      message:      string
      fieldErrors?: PortalFieldErrors
    }

/** Contenu de la sélection chiffrée. Clés courtes : la sélection voyage dans le formulaire. */
interface Selection {
  v:  string                  // marchand
  t:  string                  // n° de suivi du colis
  p:  DeliveryProvider        // transporteur qui l'a trouvé
  o:  string                  // n° de commande de la session
  n:  string[]                // noms des produits
  e:  string                  // email du client
  ph: string                  // téléphone saisi
  pv: boolean                 // téléphone comparé au colis
  x:  number                  // expiration (ms)
}

const selectionContext = (vendorId: string) => `public-return:${vendorId}`

/** N° de suivi tel que saisi, sans espaces. */
export function normalizeTracking(raw: string): string {
  return raw.replace(/\s+/g, '').trim()
}

function validate(input: PortalLookupInput): { fieldErrors: PortalFieldErrors } | { tracking: string; phone: string; email: string } {
  const tracking = normalizeTracking(input.trackingNumber ?? '')
  const phone    = (input.phone ?? '').trim()
  const email    = (input.email ?? '').trim().toLowerCase()
  const fieldErrors: PortalFieldErrors = {}
  if (!TRACKING_RE.test(tracking)) fieldErrors.trackingNumber = 'Saisissez le numéro de suivi indiqué sur votre colis.'
  if (!isUsableCustomerPhone(phone) || phone.replace(/\D/g, '').length > MAX_PHONE_DIGITS || /[^\d\s+().-]/.test(phone)) {
    fieldErrors.phone = 'Saisissez le téléphone utilisé pour la commande (ex. 0555 12 34 56).'
  }
  if (!EMAIL_RE.test(email) || email.length > 254) fieldErrors.email = 'Saisissez une adresse e-mail valide.'
  return Object.keys(fieldErrors).length > 0 ? { fieldErrors } : { tracking, phone, email }
}

/** Noms affichables des produits : texte du transporteur, sans balise, tronqué. */
function productNames(shipment: TrackedShipment): string[] {
  const names = (shipment.products ?? [])
    .map((p) => (p.productName ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_PRODUCT_NAME))
    .filter((n) => n !== '')
  // Le transporteur ne décrit pas le contenu : le client désigne le colis entier.
  return names.length > 0 ? names : [`Colis ${shipment.trackingNumber ?? shipment.externalParcelId}`]
}

/** Téléphone du colis comparé à celui saisi. `masked` : le transporteur n'en fournit aucun. */
type PhoneCheck = 'match' | 'masked' | 'mismatch'

function checkPhone(shipment: TrackedShipment, phone: string): PhoneCheck {
  const parcelPhones = (shipment.customerPhones ?? []).filter((p): p is string => phoneKey(p) !== null)
  if (parcelPhones.length === 0) return 'masked'
  return phoneMatches(phone, parcelPhones) === true ? 'match' : 'mismatch'
}

/**
 * Réponse d'un transporteur. `none` : non connecté, rien n'a été demandé ;
 * `unreadable` : identifiants indéchiffrables (déjà journalisés), compté
 * comme une erreur.
 */
type PortalAnswer = TrackedShipmentLookup | { status: 'none' } | { status: 'unreadable' }

const isDeliveredParcel = (s: TrackedShipment) => s.delivered && !s.returned

/**
 * Colis retenu parmi les réponses (société indiquée d'abord, puis ordre du
 * catalogue) : téléphone qui correspond, puis téléphone masqué ; à égalité,
 * un colis livré d'abord, puis l'ordre des réponses. Aucun colis à ce
 * téléphone : `not_found`, ou `error` si un transporteur n'a pas pu répondre
 * (on ne conclut pas à « introuvable »). Le second cas ne dépend pas de
 * l'existence d'un colis au téléphone différent : rien n'est révélé.
 */
export function pickPortalParcel(
  answers: ReadonlyArray<{ provider: DeliveryProvider; result: PortalAnswer }>,
  phone:   string,
):
  | { status: 'found'; provider: DeliveryProvider; shipment: TrackedShipment; phoneVerified: boolean }
  | { status: 'not_found'; phoneMismatch: boolean }
  | { status: 'error' } {
  const found = answers.flatMap(({ provider, result }, order) =>
    result.status === 'found' ? [{ provider, shipment: result.shipment, phone: checkPhone(result.shipment, phone), order }] : [])
  const eligible = found
    .filter((f) => f.phone !== 'mismatch')
    .sort((a, b) =>
      (a.phone === 'match' ? 0 : 1) - (b.phone === 'match' ? 0 : 1)
      || Number(isDeliveredParcel(b.shipment)) - Number(isDeliveredParcel(a.shipment))
      || a.order - b.order)
  const best = eligible[0]
  if (best) return { status: 'found', provider: best.provider, shipment: best.shipment, phoneVerified: best.phone === 'match' }
  if (answers.some((a) => a.result.status === 'error' || a.result.status === 'unreadable')) return { status: 'error' }
  return { status: 'not_found', phoneMismatch: found.length > 0 }
}

async function findAcrossProviders(
  vendorId:  string,
  providers: readonly DeliveryProvider[],
  tracking:  string,
  phone:     string,
  hint:      DeliveryProvider | null,
): Promise<ReturnType<typeof pickPortalParcel>> {
  const answers = await searchCarriers<PortalAnswer>({
    providers,
    hint,
    query: async (provider, signal) => {
      const finder = DELIVERY_ADAPTERS[provider].findShipmentByTracking
      if (!finder) return { status: 'none' }
      const creds = await getActiveDeliveryCredentials(vendorId, provider)
      if (!creds.ok) return { status: creds.reason === 'unreadable' ? 'unreadable' : 'none' }
      try {
        return await finder(creds.credentials, tracking, { signal })
      } catch {
        // Le contrat dit « ne lève jamais » : filet de sécurité.
        return { status: 'error', code: 'internal' }
      }
    },
    // La société indiquée suffit si elle donne un colis livré au bon téléphone.
    conclusive: (r) => r.status === 'found' && isDeliveredParcel(r.shipment) && checkPhone(r.shipment, phone) !== 'mismatch',
    timedOut:   () => ({ status: 'error', code: 'timeout' }),
  })

  for (const { provider, result } of answers) {
    // `diagnostic` (code `unexpected` seulement) : statut HTTP, `success`,
    // message nettoyé et tronqué ; jamais un secret, un téléphone ni le corps.
    if (result.status === 'error') {
      log.warn('public_return.carrier_error', { vendorId, provider, code: result.code, ...result.diagnostic })
    }
  }
  return pickPortalParcel(answers, phone)
}

export async function lookupPortalParcel(input: PortalLookupInput): Promise<PortalLookupResult> {
  const vendor = await findPortalVendor(input.slug)
  if (vendor.status === 'not_found') return { ok: false, code: 'VENDOR_NOT_FOUND', message: 'Boutique introuvable.' }
  if (vendor.status === 'closed')    return { ok: false, code: 'CLOSED', message: PORTAL_MESSAGES.CLOSED }

  const valid = validate(input)
  if ('fieldErrors' in valid) {
    return { ok: false, code: 'INVALID', message: PORTAL_MESSAGES.INVALID, fieldErrors: valid.fieldErrors }
  }

  // Limites AVANT tout appel au transporteur : par IP, puis par n° de suivi
  // (tous marchands confondus, insensible à la casse).
  const ipAllowed = await checkRateLimit(`portal-lookup:ip:${input.ip}`, PORTAL_IP_LIMIT.max, PORTAL_IP_LIMIT.windowMs)
  const trackingAllowed = ipAllowed && await checkRateLimit(
    `portal-lookup:tracking:${valid.tracking.toLowerCase()}`, PORTAL_TRACKING_LIMIT.max, PORTAL_TRACKING_LIMIT.windowMs,
  )
  if (!ipAllowed || !trackingAllowed) {
    log.info('public_return.lookup', { vendorId: vendor.vendorId, outcome: 'rate_limited' })
    return { ok: false, code: 'RATE_LIMITED', message: PORTAL_MESSAGES.RATE_LIMITED }
  }

  // Société indiquée : seulement l'un des transporteurs interrogés, sinon ignorée.
  const hint  = validCarrierHint(input.carrier, vendor.providers)
  const found = await findAcrossProviders(vendor.vendorId, vendor.providers, valid.tracking, valid.phone, hint)
  if (found.status === 'error') {
    log.info('public_return.lookup', { vendorId: vendor.vendorId, outcome: 'unavailable' })
    return { ok: false, code: 'UNAVAILABLE', message: PORTAL_MESSAGES.UNAVAILABLE }
  }
  // Téléphone d'abord : un colis existant mais d'un autre client reçoit la
  // même réponse qu'un n° inconnu, avant toute information sur sa livraison.
  if (found.status === 'not_found') {
    log.info('public_return.lookup', { vendorId: vendor.vendorId, outcome: found.phoneMismatch ? 'phone_mismatch' : 'not_found' })
    return { ok: false, code: 'NOT_FOUND', message: PORTAL_MESSAGES.NOT_FOUND }
  }

  const { shipment, provider, phoneVerified } = found

  if (shipment.returned || !shipment.delivered) {
    log.info('public_return.lookup', { vendorId: vendor.vendorId, provider, outcome: 'not_delivered' })
    return { ok: false, code: 'NOT_DELIVERED', message: PORTAL_MESSAGES.NOT_DELIVERED }
  }

  const products = productNames(shipment)
  const trackingNumber = shipment.trackingNumber ?? valid.tracking
  const selection: Selection = {
    v:  vendor.vendorId,
    t:  trackingNumber,
    p:  provider,
    // N° de commande du marchand porté par le colis ; à défaut, le n° de suivi.
    o:  (shipment.orderReference?.trim() || trackingNumber).slice(0, MAX_ORDER_ID),
    n:  products,
    e:  valid.email,
    ph: valid.phone,
    pv: phoneVerified,
    x:  Date.now() + SELECTION_TTL_MS,
  }

  log.info('public_return.lookup', { vendorId: vendor.vendorId, provider, outcome: 'found', phoneVerified })
  return {
    ok:        true,
    selection: encrypt(JSON.stringify(selection), selectionContext(vendor.vendorId)),
    products,
  }
}

// ─────────────────────────────────────────────────────────────
// Étape 2 — produit choisi, session de retour
// ─────────────────────────────────────────────────────────────

export interface PortalStartInput {
  slug:         string
  selection:    string
  productIndex: number
  ip:           string
}

export type PortalStartResult =
  | { ok: true; token: string }
  | { ok: false; code: 'VENDOR_NOT_FOUND' | 'CLOSED' | 'EXPIRED' | 'INVALID' | 'RATE_LIMITED'; message: string }

function readSelection(raw: string, vendorId: string): Selection | null {
  try {
    const s = JSON.parse(decrypt(raw, selectionContext(vendorId))) as Selection
    if (s.v !== vendorId || typeof s.x !== 'number' || s.x < Date.now()) return null
    if (!Array.isArray(s.n) || s.n.length === 0 || !DELIVERY_PROVIDER_KEYS.includes(s.p)) return null
    return s
  } catch {
    // Altérée, d'un autre marchand, ou chiffrée avec une autre clé.
    return null
  }
}

export async function startPortalReturn(input: PortalStartInput): Promise<PortalStartResult> {
  const vendor = await findPortalVendor(input.slug)
  if (vendor.status === 'not_found') return { ok: false, code: 'VENDOR_NOT_FOUND', message: 'Boutique introuvable.' }
  if (vendor.status === 'closed')    return { ok: false, code: 'CLOSED', message: PORTAL_MESSAGES.CLOSED }

  const selection = readSelection(input.selection ?? '', vendor.vendorId)
  if (!selection) return { ok: false, code: 'EXPIRED', message: PORTAL_MESSAGES.EXPIRED }

  const index = input.productIndex
  if (!Number.isInteger(index) || index < 0 || index >= selection.n.length) {
    return { ok: false, code: 'INVALID', message: 'Choisissez le produit à retourner.' }
  }

  const allowed = await checkRateLimit(`portal-start:ip:${input.ip}`, PORTAL_START_LIMIT.max, PORTAL_START_LIMIT.windowMs)
  if (!allowed) return { ok: false, code: 'RATE_LIMITED', message: PORTAL_MESSAGES.RATE_LIMITED }

  const token = 'ret_' + randomBytes(24).toString('base64url')
  const created = await prisma.returnSession.create({
    data: {
      token,
      // Lien direct vers le marchand, sans clé API.
      merchantId:            vendor.vendorId,
      orderId:               selection.o,
      customerEmail:         selection.e,
      // Jamais celui du transporteur : le client le saisit sur le formulaire.
      customerName:          '',
      customerPhone:         selection.ph,
      productName:           selection.n[index],
      shopName:              vendor.companyName,
      trackingNumber:        selection.t,
      deliveryProvider:      selection.p,
      customerPhoneVerified: selection.pv,
      expiresAt:             new Date(Date.now() + PORTAL_SESSION_TTL_MS),
    },
    select: { id: true },
  })

  log.info('public_return.session_created', { sessionId: created.id, vendorId: vendor.vendorId, provider: selection.p })
  return { ok: true, token }
}
