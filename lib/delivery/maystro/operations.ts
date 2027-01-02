// lib/delivery/maystro/operations.ts — Flowmerce
//
// Opérations logistiques chez Maystro Delivery, pour lib/delivery/operations.ts
// (docs/livraison/maystro-api.md). Serveur uniquement. Toujours lancées par le
// marchand ; la commande d'origine est RELUE juste avant.
//
//   Exchange → EXCHANGE       POST /api/create-exchange/ : UNE commande (NEW), le
//                             livreur remet le nouveau produit et reprend
//                             l'ancien ; le marchand confirme « Produit reçu »
//                             (adapter.parcelManualSteps)
//   Refund   → REFUND         POST /api/refunds/ : UNE commande (RETURN), le
//                             livreur récupère le produit ET rend l'argent au
//                             client, pris sur le solde Maystro du marchand.
//                             Terminé quand le produit est revenu (statut 52).
//   Repair   → REPAIR_PICKUP  aucun appel : étape manuelle (adapter.manualSteps)
//            → REPAIR_RESEND  POST /api/orders/ : commande NEW
//
// Maystro n'accepte un échange ou un remboursement que sur une commande livrée,
// et une seule fois par commande.
//
// Montants : `total_price` (renvoi) est tout ce que le client paie, livraison
// comprise. Pour un échange, la doc dit de `product_price` « ce que le client
// paie », mais son exemple de réponse y AJOUTE la livraison dans `total_price` :
// NON CONFIRMÉ, Flowmerce suit le texte. En dessous de `min_total_price`,
// Maystro prend la différence sur le solde, ou refuse (code 10) : annoncé dans
// la fenêtre, jamais bloqué ici.
//
// Destinataire : nom, téléphone et adresse viennent de la commande d'origine.
// L'adresse d'un stop desk est vide : le destinataire est alors demandé.
//
// Stop desk : seulement dans la commune principale de la wilaya ; il n'a pas
// d'identifiant à la création, c'est la COMMUNE qui le désigne. Le code d'un
// bureau proposé est donc l'identifiant de sa commune.
//
// Boutique « Premium » (stock gardé par Maystro) : le produit échangé part de
// l'entrepôt de Maystro et y revient, jamais chez le marchand. Refusé
// clairement, avant toute écriture.
//
// Référence : `FLW-<réclamation>-<ECH|RMB|REN>` dans `external_id`, déterministe.
// Maystro n'empêche pas deux commandes de la porter : l'opération est cherchée
// sous cette référence avant toute relance.

import type { DeliveryOperationType } from '@prisma/client'
import { OperationInputError } from '@/lib/delivery/errors'
import type {
  CatalogProduct,
  CreatedOperation,
  DeliveryDesk,
  DeliveryMode,
  DraftProduct,
  OperationInput,
  OperationPreview,
  OperationTarget,
} from '@/lib/delivery/types'
import {
  createMaystroExchange,
  createMaystroOrder,
  createMaystroRefund,
  getMaystroCenterCommune,
  getMaystroCommunes,
  getMaystroDeskName,
  getMaystroHistory,
  getMaystroOptions,
  getMaystroOrder,
  isMaystroId,
  MAYSTRO_CARRIER,
  MaystroError,
  searchMaystroOrders,
  searchMaystroProducts,
  type MaystroAuth,
  type MaystroExchangeBody,
  type MaystroItemInput,
  type MaystroOptions,
  type MaystroOrder,
  type MaystroOrderBody,
  type MaystroRefundBody,
} from './client'
import { maystroPath } from './shipments'
import { MAYSTRO_COLLECTED_OR_CANCELLED, MAYSTRO_STATUS, maystroStatusName } from './states'

/** Demande préparée par `buildMaystroOperation`, opaque pour le code métier. */
export type MaystroOperationRequest =
  | { kind: 'exchange'; body: MaystroExchangeBody }
  | { kind: 'refund';   body: MaystroRefundBody }
  | { kind: 'order';    body: MaystroOrderBody }

const NAME_MAX  = 100
const PHONE_MAX = 20

const SUFFIX = { EXCHANGE: 'ECH', REFUND: 'RMB', REPAIR_RESEND: 'REN' } as const
const LABEL  = { EXCHANGE: 'échange', REFUND: 'remboursement', REPAIR_RESEND: 'renvoi après réparation' } as const
type MaystroOperationType = keyof typeof SUFFIX

const automatic = (type: DeliveryOperationType): type is MaystroOperationType => type in SUFFIX

const MANUAL = `Créez cette opération vous-même dans votre espace ${MAYSTRO_CARRIER}.`
const fmtDa  = (n: number) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} DA`

// ── Messages ─────────────────────────────────────────────────────────────────

/** Codes documentés d'une commande refusée (doc « Order error codes »). */
const ORDER_ERRORS: Readonly<Record<number, string>> = {
  10:  `Montant refusé par ${MAYSTRO_CARRIER} : il est sous le tarif de livraison, ou votre solde ${MAYSTRO_CARRIER} ne suffit pas.`,
  20:  'Adresse du client manquante.',
  30:  'Nom ou téléphone du client manquant ou trop long.',
  40:  `Wilaya ou commune non desservie par ${MAYSTRO_CARRIER}.`,
  45:  'Mode de livraison indisponible pour cette commune : choisissez-en un autre.',
  50:  `Produit refusé par ${MAYSTRO_CARRIER} : vérifiez-le dans votre catalogue ${MAYSTRO_CARRIER}.`,
  55:  `Une commande en cours existe déjà chez ${MAYSTRO_CARRIER} pour ce client, depuis moins de 24 heures. Réessayez plus tard.`,
  70:  `Aucun tarif de livraison ${MAYSTRO_CARRIER} pour cette commune. Contactez ${MAYSTRO_CARRIER}.`,
  110: `Quantité au-dessus de la limite de votre boutique ${MAYSTRO_CARRIER}.`,
  120: `Votre boutique ${MAYSTRO_CARRIER} n’est pas autorisée à créer des commandes. Contactez ${MAYSTRO_CARRIER}.`,
}

const ALREADY_HANDLED =
  `Cette commande a déjà été échangée ou remboursée chez ${MAYSTRO_CARRIER}, qui ne l’accepte qu’une fois. `
  + `Vérifiez dans votre espace ${MAYSTRO_CARRIER}.`
const notDelivered = (type: MaystroOperationType) =>
  `${MAYSTRO_CARRIER} n’accepte un ${LABEL[type]} que sur une commande livrée. ${MANUAL}`

/** Message affichable pour une erreur Maystro (jamais la clé). */
export function maystroErrorMessage(err: unknown, phase: 'read' | 'create'): string {
  if (err instanceof OperationInputError) return err.message
  if (!(err instanceof MaystroError)) return 'Une erreur est survenue. Réessayez.'
  if (err.permissionMissing) {
    return `Votre clé API ${MAYSTRO_CARRIER} n’a pas la permission nécessaire pour cette action. `
      + `Créez une clé avec toutes les permissions demandées, puis reconnectez ${MAYSTRO_CARRIER} dans Intégration livraison.`
  }
  switch (err.code) {
    case 'unauthorized':
      return `Clé API ${MAYSTRO_CARRIER} refusée ou expirée (elle dure 90 jours). `
        + `Créez-en une nouvelle, puis reconnectez ${MAYSTRO_CARRIER} dans Intégration livraison.`
    case 'rate_limited': return `Quota de requêtes ${MAYSTRO_CARRIER} atteint. Réessayez dans une minute.`
    case 'unreachable':  return `${MAYSTRO_CARRIER} est injoignable. Réessayez.`
    case 'timeout':
      return phase === 'create'
        ? `${MAYSTRO_CARRIER} n’a pas répondu à temps. Statut incertain, vérification en cours.`
        : `${MAYSTRO_CARRIER} n’a pas répondu à temps. Réessayez.`
    case 'search_incomplete':
      return `${MAYSTRO_CARRIER} n’a pas pu terminer la recherche anti-doublon. Statut incertain.`
    case 'unexpected': {
      const known = err.orderErrors.map((e) => (e.code === null ? undefined : ORDER_ERRORS[e.code])).filter((m): m is string => !!m)
      if (known.length > 0) return [...new Set(known)].join(' ')
      // Deux refus documentés sans code, en anglais.
      if (/already been (refunded|exchanged)/i.test(err.detail ?? '')) return ALREADY_HANDLED
      if (/not delivered yet/i.test(err.detail ?? '')) return `${MAYSTRO_CARRIER} n’accepte cette opération que sur une commande livrée.`
      if (err.detail) return `${MAYSTRO_CARRIER} a refusé la demande : ${err.detail}`
      if (err.status && err.status >= 400 && err.status < 500) return `${MAYSTRO_CARRIER} a refusé la demande (HTTP ${err.status}).`
      return `Réponse inattendue de ${MAYSTRO_CARRIER}. Réessayez.`
    }
  }
}

/** Téléphone algérien, `0XXXXXXXXX` (9 chiffres pour un fixe) ; null sinon. */
export function maystroPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00213')) d = `0${d.slice(5)}`
  else if (d.startsWith('213') && d.length >= 11) d = `0${d.slice(3)}`
  else if (/^[5-7]\d{8}$/.test(d)) d = `0${d}`
  return /^0[5-7]\d{8}$/.test(d) || /^0[2-4]\d{7}$/.test(d) ? d : null
}

/** Référence stable et unique par réclamation et par opération (`external_id`, 100 caractères au plus). */
export function maystroReference(claimId: string, type: MaystroOperationType): string {
  return `FLW-${claimId.trim()}-${SUFFIX[type]}`.slice(0, 100)
}

// ── Commande d'origine ───────────────────────────────────────────────────────

/** Commande d'origine relue, avec les contrôles de l'opération ; sinon aucune création. Lève. */
async function originalOrder(
  auth: MaystroAuth,
  id:   string,
  type: MaystroOperationType,
): Promise<{ order: MaystroOrder; wilaya: number }> {
  const [order, history] = await Promise.all([getMaystroOrder(auth, id), getMaystroHistory(auth, id)])
  if (!order || order.isRefund) {
    throw new OperationInputError(`Commande d’origine introuvable chez ${MAYSTRO_CARRIER}. ${MANUAL}`)
  }
  // Statuts 11 (« En attente » de stock) et 12 (« Hors stock ») : propres aux boutiques Premium.
  if (order.stockManaged === true || maystroPath(history).some((s) => s === 11 || s === 12)) {
    throw new OperationInputError(
      `${MAYSTRO_CARRIER} garde le stock de cette boutique (Premium) : le produit repart de son entrepôt et y revient. ${MANUAL}`,
    )
  }
  if (type !== 'REPAIR_RESEND') {
    if (order.alreadyHandled) throw new OperationInputError(ALREADY_HANDLED)
    if (order.status !== MAYSTRO_STATUS.DELIVERED) throw new OperationInputError(notDelivered(type))
  }
  if (order.wilayaId === null) {
    throw new OperationInputError(`Wilaya de la commande d’origine inconnue chez ${MAYSTRO_CARRIER}. ${MANUAL}`)
  }
  return { order, wilaya: order.wilayaId }
}

/** Commune du CLIENT, connue seulement si la commande d'origine était à domicile. */
const customerCommune = (order: MaystroOrder): number | null => (order.deliveryType === 1 ? order.communeId : null)

// ── Produits ─────────────────────────────────────────────────────────────────

interface OrderLine {
  /** Identifiant du produit, ou rang de la ligne s'il n'en a pas. */
  key:       string
  productId: string | null
  name:      string | null
  quantity:  number
}

/** Produits remis au client : sur un échange, pas ceux qui lui ont été repris. */
const orderLines = (order: MaystroOrder): OrderLine[] =>
  order.products.filter((p) => !p.takenBack).map((p, i) => ({
    key: p.productId ?? `ligne-${i + 1}`, productId: p.productId, name: p.description, quantity: p.quantity,
  }))

/** Produit réclamé, de façon certaine : rapproché à la vérification, ou seul produit de la commande. */
function certainLine(lines: readonly OrderLine[], matched: string | null): OrderLine | null {
  const id = matched?.trim()
  return (id ? lines.find((l) => l.productId === id) : undefined) ?? (lines.length === 1 ? lines[0] : null)
}

/** Produit choisi par le marchand dans la commande d'origine ; null : aucun choix transmis. */
function chosenLine(lines: readonly OrderLine[], key: string | null): OrderLine | null {
  if (!key) return null
  const hit = lines.find((l) => l.key === key)
  if (!hit) throw new OperationInputError('Ce produit n’est pas dans la commande d’origine : choisissez-en un dans la liste.')
  return hit
}

/** Produit du catalogue ; sans identifiant, désigné par son nom (Maystro le crée alors dans le catalogue). */
function toItem(line: OrderLine, quantity: number): MaystroItemInput {
  if (line.productId) return { product: line.productId, quantity }
  if (!line.name) throw new OperationInputError(`Produit illisible dans la commande d’origine chez ${MAYSTRO_CARRIER}. ${MANUAL}`)
  return { product: '', description: line.name, quantity }
}

const toDraft = (l: OrderLine): DraftProduct => ({
  productId: l.key,
  name:      l.name ? (l.quantity > 1 ? `${l.name} (×${l.quantity})` : l.name) : null,
  sku:       null,
})

function details(type: MaystroOperationType, order: MaystroOrder, input: OperationInput): MaystroItemInput[] {
  const lines   = orderLines(order)
  const chosen  = chosenLine(lines, input.productId)
  const certain = certainLine(lines, input.matchedProductSku)

  if (type !== 'EXCHANGE') {
    const line = chosen ?? certain
    if (!line) throw new OperationInputError('Choisissez le produit concerné dans la liste.')
    return [toItem(line, 1)]
  }

  // Échange : l'ancien produit est le produit réclamé ; à défaut, celui choisi.
  const back = certain ?? chosen
  if (!back) {
    throw new OperationInputError(
      `Le produit à reprendre n’a pas été retrouvé avec certitude dans la commande d’origine. ${MANUAL}`,
    )
  }
  if (input.quantity > back.quantity) {
    throw new OperationInputError(`Quantité supérieure à celle de la commande d’origine (${back.quantity}).`)
  }
  let sent: MaystroItemInput
  if (input.catalogProduct) {
    if (!isMaystroId(input.catalogProduct.productId)) throw new OperationInputError('Produit du catalogue invalide : choisissez-le dans la liste.')
    sent = { product: input.catalogProduct.productId, quantity: input.quantity }
  } else {
    sent = toItem(chosen ?? back, input.quantity)
  }
  return [{ ...toItem(back, input.quantity), is_exchange: true }, { ...sent, is_exchange: false }]
}

/** Catalogue Maystro du marchand (échange vers un autre produit). Le prix n'y figure pas. Lève. */
export async function searchMaystroCatalog(auth: MaystroAuth, keyword: string): Promise<CatalogProduct[]> {
  return (await searchMaystroProducts(auth, keyword)).map((p) => ({
    productId: p.id, name: p.name, sku: p.ref, price: null, length: null, width: null, height: null, weight: null,
  }))
}

// ── Destinations ─────────────────────────────────────────────────────────────

/** Liste indicative : indisponible, la fenêtre s'ouvre quand même. */
const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null)

/**
 * Stop desks de la wilaya : celui de sa commune principale, et celui de la
 * commune de la commande d'origine s'il y en a un. Sans tarif : non proposé,
 * Maystro refuserait la commande. Lève.
 */
async function wilayaDesks(auth: MaystroAuth, order: MaystroOrder, wilaya: number): Promise<DeliveryDesk[]> {
  const center   = await getMaystroCenterCommune(auth, wilaya)
  const communes = [...new Set([order.communeId, center].filter((c): c is number => c !== null))]
  const desks    = await Promise.all(communes.map(async (commune) => {
    const [name, options] = await Promise.all([getMaystroDeskName(auth, commune), getMaystroOptions(auth, commune)])
    return name && options.stopDesk ? { code: String(commune), name, commune: null, fee: options.stopDesk.price } : null
  }))
  return desks.filter((d) => d !== null)
}

/** Phrase de la fenêtre sur les montants. */
function amountNote(type: MaystroOperationType, home: MaystroOptions | null): string {
  if (type === 'REFUND') {
    return `À domicile, le livreur récupère le produit et rend l’argent au client ; en stop desk, le client rapporte le produit au bureau. `
      + `Le montant rendu est pris sur votre solde ${MAYSTRO_CARRIER}.`
  }
  const min = home?.home?.minTotal ?? null
  return `Montant encaissé inférieur ${min ? `à ${fmtDa(min)}` : 'au tarif de livraison'} : ${MAYSTRO_CARRIER} prend la différence `
    + 'sur votre solde, et refuse l’opération s’il ne suffit pas.'
}

/**
 * Fenêtre de confirmation : relit la commande d'origine, les tarifs, le stop
 * desk de la wilaya et, si la commune du client est inconnue, ses communes.
 * N'écrit rien. Lève.
 */
export async function previewMaystroOperation(
  auth:   MaystroAuth,
  type:   DeliveryOperationType,
  target: OperationTarget,
): Promise<OperationPreview> {
  if (!automatic(type)) throw new OperationInputError(`Cette opération n’est pas disponible chez ${MAYSTRO_CARRIER}.`)
  const { order, wilaya } = await originalOrder(auth, target.externalParcelId, type)
  const commune = customerCommune(order)
  const [home, desks, communes] = await Promise.all([
    commune === null ? null : orNull(getMaystroOptions(auth, commune)),
    orNull(wilayaDesks(auth, order, wilaya)),
    commune === null ? orNull(getMaystroCommunes(auth, wilaya)) : null,
  ])

  const hasDesks = !!desks && desks.length > 0
  const wasDesk  = order.deliveryType === 2 || order.deliveryType === 3
  const mode: DeliveryMode = wasDesk && hasDesks ? 'STOP_DESK' : 'HOME'
  const desk = desks?.find((d) => d.code === String(order.communeId)) ?? (desks?.length === 1 ? desks[0] : null)
  const fees = { HOME: home?.home?.price ?? null, STOP_DESK: (desk ?? desks?.[0])?.fee ?? null }
  const lines = orderLines(order)
  const notes = [
    desks === null ? `Stop desk ${MAYSTRO_CARRIER} indisponible pour le moment : livraison à domicile.`
      : !hasDesks ? `Aucun stop desk ${MAYSTRO_CARRIER} dans cette wilaya : livraison à domicile.`
      : order.deliveryType === null ? 'Mode de la commande d’origine inconnu : vérifiez.'
      : `Prérempli avec le mode de la commande d’origine (${wasDesk ? 'stop desk' : 'à domicile'}).`,
    home && !home.home ? `Aucun tarif ${MAYSTRO_CARRIER} à domicile pour cette commune : contactez ${MAYSTRO_CARRIER}.` : null,
    commune === null && !communes?.length
      ? `Liste des communes ${MAYSTRO_CARRIER} indisponible : livraison à domicile impossible pour le moment.` : null,
    amountNote(type, home),
  ]
  return {
    products:             lines.map(toDraft),
    preselectedProductId: certainLine(lines, target.matchedProductSku)?.key ?? null,
    estimatedFees:        fees[mode],
    ...(type === 'EXCHANGE' ? {} : { productChoice: true }),
    // Coordonnées incomplètes (un stop desk n'a pas d'adresse) : demandées au marchand.
    ...(order.customerName && order.phone && order.address ? {} : { recipientRequired: true }),
    deliveryMode: {
      value:    mode,
      detected: order.deliveryType !== null,
      fees,
      desks:    desks ?? [],
      desk:     desk?.code ?? null,
      // Avec des bureaux, la fenêtre ne demande la commune qu'à domicile.
      ...(communes && communes.length > 0 ? { communes: communes.map(({ name }) => ({ name, hasStopDesk: true })) } : {}),
      note:     notes.filter(Boolean).join(' '),
    },
  }
}

// ── Création ─────────────────────────────────────────────────────────────────

/** Bureau choisi, revérifié dans la liste relue : il existe, dans la wilaya du client. */
async function checkedDesk(
  auth: MaystroAuth, order: MaystroOrder, wilaya: number, stationCode: string | null | undefined,
): Promise<DeliveryDesk> {
  const code = stationCode?.trim() ?? ''
  if (!code) throw new OperationInputError('Choisissez le bureau stop desk, ou passez à domicile.')
  const desk = (await wilayaDesks(auth, order, wilaya)).find((d) => d.code === code)
  if (!desk) {
    throw new OperationInputError(`Bureau ${MAYSTRO_CARRIER} inconnu ou hors de la wilaya du client : choisissez-en un dans la liste.`)
  }
  return desk
}

/** Commune choisie, revérifiée dans la wilaya du client. */
async function checkedCommune(auth: MaystroAuth, wilaya: number, commune: string | null | undefined): Promise<number> {
  const wanted = commune?.trim()
  if (!wanted) throw new OperationInputError('Choisissez la commune du client, ou passez en stop desk.')
  const found = (await getMaystroCommunes(auth, wilaya)).find((c) => c.name === wanted)
  if (!found) throw new OperationInputError(`Commune inconnue de ${MAYSTRO_CARRIER} dans cette wilaya : choisissez-en une dans la liste.`)
  return found.id
}

/** Destinataire : celui saisi par le marchand, sinon celui de la commande d'origine. */
function recipientOf(order: MaystroOrder, input: OperationInput): { name: string; phone: string; phone2: string | null; address: string } {
  const r = input.recipient
  if (!r) {
    if (!order.customerName || !order.phone) {
      throw new OperationInputError('Renseignez le prénom, le nom et le téléphone du destinataire.')
    }
    return {
      name:    order.customerName.slice(0, NAME_MAX),
      phone:   maystroPhone(order.phone) ?? order.phone.slice(0, PHONE_MAX),
      phone2:  maystroPhone(order.phone2),
      address: order.address ?? '',
    }
  }
  const name = `${r.firstName} ${r.lastName}`.trim()
  if (!name || !r.phone) throw new OperationInputError('Renseignez le prénom, le nom et le téléphone du destinataire.')
  if (name.length > NAME_MAX) throw new OperationInputError(`Nom du destinataire trop long : ${NAME_MAX} caractères au plus.`)
  const phone = maystroPhone(r.phone)
  if (!phone) throw new OperationInputError('Téléphone du destinataire invalide.')
  return { name, phone, phone2: null, address: r.address?.trim() ?? '' }
}

/** Relit la commande d'origine et construit la demande, sans rien créer. Lève. */
export async function buildMaystroOperation(
  auth:  MaystroAuth,
  type:  DeliveryOperationType,
  input: OperationInput,
): Promise<MaystroOperationRequest> {
  if (!automatic(type)) throw new OperationInputError(`Cette opération n’est pas disponible chez ${MAYSTRO_CARRIER}.`)
  if (!Number.isFinite(input.amount) || input.amount < 0) throw new OperationInputError('Montant invalide.')
  if (type === 'REFUND' && input.amount === 0) {
    throw new OperationInputError('Indiquez le montant à rendre au client : le livreur le lui remet.')
  }

  const { order, wilaya } = await originalOrder(auth, input.externalParcelId, type)
  const items     = details(type, order, input)
  const recipient = recipientOf(order, input)
  const mode: DeliveryMode = input.deliveryMode ?? (order.deliveryType === 1 ? 'HOME' : 'STOP_DESK')

  let commune: number
  let address = recipient.address
  if (mode === 'STOP_DESK') {
    const desk = await checkedDesk(auth, order, wilaya, input.stationCode)
    commune = Number(desk.code)
    // Obligatoire même en stop desk, où elle ne sert pas.
    address ||= `Stop desk ${desk.name}`
  } else {
    if (!address) throw new OperationInputError('Renseignez l’adresse du client, ou passez en stop desk.')
    commune = customerCommune(order) ?? await checkedCommune(auth, wilaya, input.commune)
  }

  const base = {
    external_id:      maystroReference(input.claimId, type),
    customer_name:    recipient.name,
    customer_phone:   recipient.phone,
    ...(recipient.phone2 && recipient.phone2 !== recipient.phone ? { customer_phone2: recipient.phone2 } : {}),
    destination_text: address,
    commune,
    delivery_type:    mode === 'STOP_DESK' ? 2 as const : 1 as const,
    express:          false as const,
    note_to_driver:   `Flowmerce – réclamation ${input.claimId.slice(-10).toUpperCase()} (${LABEL[type]})`,
    details:          items,
  }
  switch (type) {
    case 'EXCHANGE':
      return { kind: 'exchange', body: { ...base, old_order: order.id, product_price: input.amount, is_exchange: true } }
    case 'REFUND':
      return { kind: 'refund', body: { ...base, old_order: order.id, product_price: input.amount, is_refund: true } }
    case 'REPAIR_RESEND':
      return { kind: 'order', body: { ...base, total_price: input.amount } }
  }
}

/** Crée l'opération : une seule requête, jamais rejouée ici. Lève un `MaystroError`. */
export async function createMaystroOperation(auth: MaystroAuth, request: MaystroOperationRequest): Promise<CreatedOperation> {
  const created = request.kind === 'exchange' ? await createMaystroExchange(auth, request.body)
    : request.kind === 'refund' ? await createMaystroRefund(auth, request.body)
    : await createMaystroOrder(auth, request.body)
  // Un remboursement commence toujours au statut 15 ; sa réponse ne le donne pas.
  const status = created.status ?? (request.kind === 'refund' ? MAYSTRO_STATUS.READY_TO_SHIP : null)
  return {
    parcels: [{
      role:             request.kind === 'refund' ? 'RETURN' : 'NEW',
      externalParcelId: created.id,
      trackingNumber:   created.displayId,
      initialState:     status === null ? null : maystroStatusName(status),
    }],
    deliveryPrice: created.fee,
    returnPrice:   null,
  }
}

/**
 * Opération déjà créée sous cette référence (`external_id`). Une livraison
 * annulée est écartée (rien n'est parti : le marchand peut recommencer) ; un
 * remboursement au statut 50 est gardé, son produit est peut-être récupéré.
 * Plusieurs : `OperationInputError`, le marchand vérifie. Liste non lue
 * jusqu'au bout : `search_incomplete`, l'absence n'est pas prouvée. Lève.
 */
export async function findExistingMaystroOperation(
  auth:      MaystroAuth,
  type:      DeliveryOperationType,
  reference: string,
  options:   { signal?: AbortSignal } = {},
): Promise<CreatedOperation | null> {
  const refund = type === 'REFUND'
  const { orders, complete } = await searchMaystroOrders(auth, reference, (o) => o.externalId === reference, options)
  const own = orders.filter((o) => refund || o.status !== MAYSTRO_STATUS.ABORTED)
  if (own.length === 0) {
    if (!complete) throw new MaystroError('search_incomplete')
    return null
  }
  if (own.length > 1) {
    throw new OperationInputError(
      `Plusieurs commandes portent déjà la référence ${reference} chez ${MAYSTRO_CARRIER}. Vérifiez dans votre espace ${MAYSTRO_CARRIER}.`,
    )
  }
  const [o] = own
  return {
    parcels: [{
      role:             refund ? 'RETURN' : 'NEW',
      externalParcelId: o.id,
      trackingNumber:   o.displayId,
      initialState:     o.status === null ? null
        : o.status === MAYSTRO_STATUS.ABORTED ? MAYSTRO_COLLECTED_OR_CANCELLED
        : maystroStatusName(o.status),
    }],
    deliveryPrice: null,
    returnPrice:   null,
  }
}
