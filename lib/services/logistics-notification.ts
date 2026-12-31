// lib/services/logistics-notification.ts — Flowmerce
//
// Notifications des opérations logistiques (lib/delivery/operations.ts,
// webhooks du transporteur) :
//   · client  : opération créée (n° de suivi, marche à suivre) ;
//   · client  : opération terminée (échange, remboursement, réparation) ;
//   · marchand : échec de livraison (colis passé en retour).
//
// Canaux existants : e-mail (lib/email.ts, `audience` explicite, donc soumis à
// l'interrupteur des envois au client) et Telegram (bots client et marchand).
// Chaque envoi laisse une ligne `LOGISTICS` dans le journal des notifications.
// Au mieux : rien ici ne lève, et aucune donnée client n'est journalisée.
//
// Une fois par opération et par événement : l'envoi est réservé par une mise
// à jour conditionnelle (`createdNotifiedAt` / `completedNotifiedAt` /
// `failedNotifiedAt` encore nuls). Deux déclencheurs concurrents (webhook,
// relevé planifié, ouverture de la réclamation, vérification d'une issue
// inconnue) n'envoient donc jamais deux fois la même notification. Un envoi
// échoué après réservation n'est pas rejoué (au plus une fois).
//
// Colis à retirer en point relais (Yalidine, Guepex) : le bureau choisi par le
// marchand est relu chez le transporteur (`adapter.fetchPickupDesk`), jamais
// supposé être celui de la commande d'origine. Illisible : le message part
// quand même, sans bureau, et invite à le demander à la boutique.

import type { DeliveryOperationType } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { DELIVERY_ADAPTERS } from '@/lib/delivery/adapters'
import { carrierLabel } from '@/lib/delivery/carrier-label'
import { getActiveDeliveryCredentials } from '@/lib/delivery/credentials'
import { deliveryErrorCode } from '@/lib/delivery/errors'
import type { PickupDesk } from '@/lib/delivery/types'
import { log } from '@/lib/logger'
import { escapeHtml, NO_REPLY_FOOTER_HTML, sendEmail } from '@/lib/email'
import { NotificationsDisabledError, NOTIFICATIONS_DISABLED } from '@/lib/notifications-switch'
import { logNotification } from '@/lib/services/notification-log'
import { customerLogisticsMessage, vendorLogisticsFailedMessage } from '@/lib/telegram/messages'
import { appUrl, telegramNotifyCustomerLogistics, telegramNotifyVendorLogistics } from '@/lib/telegram/notify'

const OPERATION_SELECT = {
  id: true, type: true, amount: true, provider: true, manualStep: true,
  parcels: { select: { role: true, trackingNumber: true, externalParcelId: true } },
  claim: {
    select: {
      id: true, vendorId: true, orderId: true, customerName: true, customerEmail: true,
      vendor: { select: { companyName: true, user: { select: { email: true } } } },
    },
  },
} as const

type NotifiedField = 'createdNotifiedAt' | 'completedNotifiedAt' | 'failedNotifiedAt'

/** Réserve l'envoi : true pour le seul appelant qui pose la date. */
async function reserve(operationId: string, field: NotifiedField): Promise<boolean> {
  const { count } = await prisma.deliveryOperation.updateMany({
    where: { id: operationId, [field]: null },
    data:  { [field]: new Date() },
  })
  return count === 1
}

async function loadOperation(operationId: string) {
  return prisma.deliveryOperation.findUnique({ where: { id: operationId }, select: OPERATION_SELECT })
}
type LoadedOperation = NonNullable<Awaited<ReturnType<typeof loadOperation>>>

/** Contexte des textes : transporteur, point relais, étape faite par le marchand. */
export interface LogisticsTextContext {
  /** Nom du transporteur ; ZR Express par défaut. */
  carrier?:  string
  /** Colis créé en point relais : le client va le retirer. */
  stopdesk?: boolean
  /** Point relais où le client retire le colis (texte brut) ; null ou absent : inconnu. */
  desk?:     string | null
  /** Étape faite par le marchand lui-même (aucun colis). */
  manual?:   boolean
  /**
   * Réparation, étape 1 : le client envoie lui-même le produit à la boutique
   * (transporteur de son choix, frais à sa charge), aucun livreur ne passe
   * (`adapter.customerShipsRepairPickup`, ex. MDM).
   */
  customerShips?: boolean
}

/** « Agence X, 5 rue Y, Oran » : la commune n'est pas répétée si l'adresse la porte déjà. */
export function pickupDeskText({ name, address, commune }: PickupDesk): string {
  const base = address && address !== name ? `${name}, ${address}` : name
  return commune && !base.toLowerCase().includes(commune.toLowerCase()) ? `${base}, ${commune}` : base
}

/** Délai total pour relire le bureau : au-delà, le message part sans lui. */
const PICKUP_DESK_TIMEOUT_MS = 12_000

/** Bureau du colis envoyé au client, relu chez le transporteur. Ne lève pas : inconnu → null. */
async function loadPickupDesk(op: LoadedOperation): Promise<string | null> {
  const adapter = DELIVERY_ADAPTERS[op.provider]
  const parcel  = op.parcels.find((p) => p.role === 'NEW')
  if (!adapter.fetchPickupDesk || !parcel) return null
  try {
    const creds = await getActiveDeliveryCredentials(op.claim.vendorId, op.provider)
    if (!creds.ok) return null
    const desk = await adapter.fetchPickupDesk(creds.credentials, parcel.externalParcelId, {
      signal: AbortSignal.timeout(PICKUP_DESK_TIMEOUT_MS),
    })
    return desk && pickupDeskText(desk)
  } catch (err) {
    log.warn('logistics.pickup_desk_unavailable', { operationId: op.id, provider: op.provider, err: deliveryErrorCode(err) })
    return null
  }
}

/** Nom affiché : société Ecotrack choisie par le marchand, sinon nom du catalogue. */
async function textContext(op: LoadedOperation, event: 'created' | 'completed'): Promise<Required<LogisticsTextContext>> {
  const adapter = DELIVERY_ADAPTERS[op.provider]
  return {
    carrier:  await carrierLabel(op.claim.vendorId, op.provider),
    stopdesk: !!adapter.stopdeskOnly,
    desk:     event === 'created' && adapter.stopdeskOnly ? await loadPickupDesk(op) : null,
    manual:   op.manualStep != null,
    customerShips: op.type === 'REPAIR_PICKUP' && op.manualStep === 'PRODUCT_RECEIVED'
      && adapter.manualSteps?.REPAIR_PICKUP === 'PRODUCT_RECEIVED' && adapter.customerShipsRepairPickup === true,
  }
}

/** N° de suivi utile au client : le colis qui part vers lui, sinon le colis retour. */
function customerTracking(op: LoadedOperation): string | null {
  const outbound = op.parcels.find((p) => p.role === 'NEW')
  const inbound  = op.parcels.find((p) => p.role === 'RETURN')
  return outbound?.trackingNumber ?? inbound?.trackingNumber ?? null
}

const fmtDa = (n: number) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} DA`

/** Texte de l'e-mail client, par type et par événement (HTML échappé). */
export function customerLogisticsText(
  type:   DeliveryOperationType,
  event:  'created' | 'completed',
  amount: number,
  ctx:    LogisticsTextContext = {},
): { subject: string; lines: string[] } {
  const due     = amount > 0 ? fmtDa(amount) : null
  const carrier = escapeHtml(ctx.carrier ?? 'ZR Express')
  if (event === 'created' && ctx.stopdesk && (type === 'EXCHANGE' || type === 'REPAIR_RESEND')) {
    const desk = ctx.desk
      ? `Point relais : <strong>${escapeHtml(ctx.desk)}</strong>.`
      : 'Demandez à la boutique l’adresse du point relais.'
    return type === 'EXCHANGE'
      ? {
          subject: 'Votre échange est en route',
          lines:   [
            `Votre nouveau produit va être envoyé par ${carrier} en point relais, où vous viendrez le retirer.`,
            desk,
            '<strong>Apportez l’ancien produit lors du retrait : il sera repris au comptoir.</strong>',
            ...(due ? [`Montant à régler au retrait : <strong>${due}</strong>.`] : []),
          ],
        }
      : {
          subject: 'Votre produit réparé est en route',
          lines:   [
            `Votre produit réparé va être envoyé par ${carrier} en point relais, où vous viendrez le retirer.`,
            desk,
            ...(due ? [`Montant à régler au retrait : <strong>${due}</strong>.`] : []),
          ],
        }
  }
  // Réparation où le client envoie lui-même le produit (ex. MDM) : aucun livreur ne passe.
  if (event === 'created' && ctx.customerShips && type === 'REPAIR_PICKUP') {
    return {
      subject: 'Envoyez votre produit pour réparation',
      lines:   [
        '<strong>Envoyez vous-même le produit à la boutique</strong>, avec le transporteur de votre choix.',
        'Les frais d’envoi sont à votre charge. Contactez la boutique si vous n’avez pas son adresse.',
        'La boutique vous préviendra à la réception du produit, puis vous le renverra réparé.',
      ],
    }
  }
  if (event === 'completed' && ctx.manual && type === 'REFUND') {
    return { subject: 'Votre remboursement est terminé', lines: ['La boutique a effectué votre remboursement.'] }
  }
  // Remboursement avec enlèvement (colis + étape du marchand, ex. Ecotrack) :
  // le livreur récupère le produit, la boutique rembourse elle-même.
  if (event === 'created' && ctx.manual && type === 'REFUND') {
    return {
      subject: 'Votre remboursement est organisé',
      lines:   [
        `Un livreur ${carrier} va passer récupérer le produit.`,
        '<strong>Remettez-lui le produit.</strong>',
        due
          ? `La boutique vous remboursera ${due} elle-même à sa réception.`
          : 'La boutique vous remboursera elle-même à sa réception.',
      ],
    }
  }
  if (event === 'created') {
    switch (type) {
      case 'EXCHANGE':
        return {
          subject: 'Votre échange est en route',
          lines:   [
            `Un livreur ${carrier} va vous apporter le nouveau produit.`,
            '<strong>Remettez l’ancien produit au livreur.</strong>',
            ...(due ? [`Montant à régler à la livraison : <strong>${due}</strong>.`] : []),
          ],
        }
      case 'REFUND':
        return {
          subject: 'Votre remboursement est organisé',
          lines:   [
            `Un livreur ${carrier} va passer récupérer le produit.`,
            due
              ? `<strong>Remettez-lui le produit : le livreur vous rendra ${due}.</strong>`
              : '<strong>Remettez-lui le produit.</strong>',
          ],
        }
      case 'REPAIR_PICKUP':
        return {
          subject: 'Récupération de votre produit pour réparation',
          lines:   [
            `Un livreur ${carrier} va passer récupérer le produit pour réparation.`,
            '<strong>Remettez-lui le produit.</strong>',
          ],
        }
      case 'REPAIR_RESEND':
        return {
          subject: 'Votre produit réparé est en route',
          lines:   [
            `Votre produit réparé a été remis à ${carrier} et va vous être livré.`,
            ...(due ? [`Montant à régler à la livraison : <strong>${due}</strong>.`] : []),
          ],
        }
    }
  }
  switch (type) {
    case 'EXCHANGE':      return { subject: 'Votre échange est terminé', lines: ['Votre échange est terminé. Merci pour votre confiance.'] }
    case 'REFUND':        return { subject: 'Votre remboursement est terminé', lines: ['Le produit est bien revenu à la boutique : votre remboursement est terminé.'] }
    case 'REPAIR_RESEND': return { subject: 'Votre réparation est terminée', lines: ['Votre produit réparé vous a été livré. La réparation est terminée.'] }
    case 'REPAIR_PICKUP': return { subject: 'Votre produit est arrivé à la boutique', lines: ['Votre produit est arrivé à la boutique pour réparation.'] }
  }
}

function emailHtml(p: {
  title:          string
  customerName:   string
  orderId:        string
  lines:          string[]
  trackingNumber: string | null
  shop:           string
  carrier:        string
}): string {
  const tracking = p.trackingNumber
    ? `<p style="margin:16px 0 0;font-size:14px;color:#0f172a;">N° de suivi ${escapeHtml(p.carrier)} : <strong style="font-family:monospace;">${escapeHtml(p.trackingNumber)}</strong></p>`
    : ''
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${escapeHtml(p.title)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:40px 16px;"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:16px;">
<tr><td style="padding:36px 40px 32px;">
  <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#94a3b8;font-weight:600;">Suivi de votre retour</p>
  <p style="margin:0 0 24px;font-size:22px;font-weight:700;color:#0f172a;">Commande #${escapeHtml(p.orderId)}</p>
  <p style="margin:0 0 16px;font-size:15px;color:#475569;">Bonjour <strong style="color:#0f172a;">${escapeHtml(p.customerName)}</strong>,</p>
  ${p.lines.map((l) => `<p style="margin:0 0 10px;font-size:14px;color:#475569;line-height:1.7;">${l}</p>`).join('\n  ')}
  ${tracking}
  <p style="margin:28px 0 0;font-size:12px;color:#94a3b8;">${escapeHtml(p.shop)} · Propulsé par Flowmerce</p>
  <p style="margin:8px 0 0;font-size:12px;color:#94a3b8;">${NO_REPLY_FOOTER_HTML}</p>
</td></tr></table>
</td></tr></table>
</body></html>`
}

async function emailCustomer(op: LoadedOperation, event: 'created' | 'completed', ctx: Required<LogisticsTextContext>): Promise<void> {
  const { subject, lines } = customerLogisticsText(op.type, event, op.amount, ctx)
  const fullSubject = `${subject} — Commande #${op.claim.orderId}`
  try {
    await sendEmail({
      to:       op.claim.customerEmail,
      audience: 'customer',
      subject:  fullSubject,
      html:     emailHtml({
        title:          subject,
        customerName:   op.claim.customerName,
        orderId:        op.claim.orderId,
        lines,
        trackingNumber: event === 'created' ? customerTracking(op) : null,
        shop:           op.claim.vendor.companyName,
        carrier:        ctx.carrier,
      }),
    })
    await logNotification({ claimId: op.claim.id, channel: 'EMAIL', kind: 'LOGISTICS', recipient: 'CUSTOMER', ok: true })
  } catch (err) {
    await logNotification({
      claimId: op.claim.id, channel: 'EMAIL', kind: 'LOGISTICS', recipient: 'CUSTOMER', ok: false,
      error: err instanceof NotificationsDisabledError ? NOTIFICATIONS_DISABLED : 'send_failed',
    })
  }
}

async function notifyCustomer(operationId: string, event: 'created' | 'completed'): Promise<void> {
  try {
    if (!(await reserve(operationId, event === 'created' ? 'createdNotifiedAt' : 'completedNotifiedAt'))) return
    const op = await loadOperation(operationId)
    if (!op) return
    const ctx = await textContext(op, event)
    await Promise.allSettled([
      emailCustomer(op, event, ctx),
      telegramNotifyCustomerLogistics(op.claim.id, customerLogisticsMessage({
        shop:           op.claim.vendor.companyName,
        orderId:        op.claim.orderId,
        customerName:   op.claim.customerName,
        type:           op.type,
        event,
        trackingNumber: event === 'created' ? customerTracking(op) : null,
        amount:         op.amount,
        stopdesk:       ctx.stopdesk,
        desk:           ctx.desk,
        manual:         ctx.manual,
        customerShips:  ctx.customerShips,
      })),
    ])
  } catch (err) {
    log.error('logistics.notify_customer_error', { operationId, event, err: err instanceof Error ? err.name : 'unknown' })
  }
}

/** Client : opération créée chez le transporteur. */
export function notifyOperationCreated(operationId: string): Promise<void> {
  return notifyCustomer(operationId, 'created')
}

/** Client : opération terminée. Pas d'envoi pour l'étape 1 d'une réparation. */
export async function notifyOperationCompleted(operationId: string, type: DeliveryOperationType): Promise<void> {
  if (type === 'REPAIR_PICKUP') return
  await notifyCustomer(operationId, 'completed')
}

/** Marchand : échec de livraison (colis passé en retour). */
export async function notifyOperationFailed(operationId: string): Promise<void> {
  try {
    if (!(await reserve(operationId, 'failedNotifiedAt'))) return
    const op = await loadOperation(operationId)
    if (!op) return
    // Remboursement, récupération : aucun colis n'allait vers le client.
    const pickup   = op.type === 'REFUND' || op.type === 'REPAIR_PICKUP'
    const tracking = op.parcels.find((p) => p.role === (pickup ? 'RETURN' : 'NEW'))?.trackingNumber ?? null
    const url      = appUrl(`/dashboard/claims/${op.claim.id}`)
    const subject  = `${pickup ? 'Récupération échouée' : 'Échec de livraison'} — Commande #${op.claim.orderId}`
    const carrier  = await carrierLabel(op.claim.vendorId, op.provider)

    const email = async () => {
      const to = op.claim.vendor.user.email
      if (!to) return
      try {
        await sendEmail({
          to,
          audience: 'vendor',
          subject,
          html: emailHtml({
            title:          subject,
            customerName:   op.claim.vendor.companyName,
            orderId:        op.claim.orderId,
            lines:          [
              pickup
                ? `La récupération du produit par ${escapeHtml(carrier)} pour cette réclamation a échoué ou a été annulée : le produit n’a pas été récupéré.`
                : `Le colis envoyé par ${escapeHtml(carrier)} pour cette réclamation est passé en retour : il n’a pas été livré au client.`,
              `<a href="${escapeHtml(url)}" style="color:#2563eb;">Ouvrir la réclamation</a>`,
            ],
            trackingNumber: tracking,
            shop:           'Flowmerce',
            carrier,
          }),
        })
        await logNotification({ claimId: op.claim.id, channel: 'EMAIL', kind: 'LOGISTICS', recipient: 'VENDOR', ok: true })
      } catch {
        await logNotification({ claimId: op.claim.id, channel: 'EMAIL', kind: 'LOGISTICS', recipient: 'VENDOR', ok: false, error: 'send_failed' })
      }
    }

    await Promise.allSettled([
      email(),
      telegramNotifyVendorLogistics(op.claim.vendorId, op.claim.id, vendorLogisticsFailedMessage({
        orderId: op.claim.orderId, type: op.type, trackingNumber: tracking, url, carrier,
      })),
    ])
  } catch (err) {
    log.error('logistics.notify_vendor_error', { operationId, err: err instanceof Error ? err.name : 'unknown' })
  }
}
