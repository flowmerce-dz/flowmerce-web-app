// lib/services/notification.ts — Flowmerce
//
// Notifications client d'une réclamation :
//   · décision immédiate (refus d'office, décision automatique du modèle) :
//     la décision est envoyée tout de suite ;
//   · sinon : « en cours de traitement » à la soumission (statut PENDING) ;
//   · « en cours d'examen » quand le marchand passe la réclamation en cours
//     (statut IN_PROGRESS) ;
//   · la décision finale quand le vendeur (ou le modèle, en reprise) la prend.
// Icônes SVG Lucide inline · Logo sans fond noir
//
// Envoi via le transport partagé de `lib/email.ts`.
//
// Images : servies en URL absolue depuis public/ (logo-mark.png, email-icons/).

import { log }    from '@/lib/logger'
import { env }    from '@/lib/env'
import { escapeHtml, NO_REPLY_FOOTER_HTML, sendEmail } from '@/lib/email'
import { prisma } from '@/lib/prisma'
import { NotificationsDisabledError, NOTIFICATIONS_DISABLED } from '@/lib/notifications-switch'
import { isWhatsAppConfigured, sendWhatsAppTemplate } from '@/lib/whatsapp/client'
import {
  CLAIM_DECISION_TEMPLATE,
  NEW_CLAIM_TEMPLATE,
  buildDecisionParams,
  buildNewClaimParams,
} from '@/lib/whatsapp/claim-templates'
import type { ClaimTypeValue, VendorDecision } from '@/lib/constants'
import { logNotification } from '@/lib/services/notification-log'
import { categoryCorrectionText, type CategoryCorrection } from '@/lib/claim-category'
import { telegramNotifyCustomerDecision, telegramNotifyCustomerStatus } from '@/lib/telegram/notify'
import { createHistoryLink } from '@/lib/customer-history'

// ── Types ─────────────────────────────────────────────────────────────────────

type NotificationStatus = 'APPROVED' | 'REJECTED' | 'IN_PROGRESS' | 'PENDING'

export interface NotificationPayload {
  /**
   * Réclamation concernée : journal des notifications, envoi Telegram et lien
   * « Détails » de WhatsApp.
   */
  claimId?:      string
  customerName:  string
  customerEmail: string
  customerPhone?: string | null
  orderId:        string
  status:         NotificationStatus
  aiDecision?:    VendorDecision | null
  claimType?:     string | null
  note?:          string | null
  /**
   * Catégorie corrigée par le marchand avant décision. Mentionnée dans l'e-mail
   * de décision (acceptation ou refus) seulement, jamais dans un suivi de statut.
   */
  categoryCorrection?: CategoryCorrection | null
}

// ── Images en URL absolue ─────────────────────────────────────────────────────
// Les SVG inline sont strippés par la plupart des clients mail — on passe par
// des PNG hébergés, référencés en URL absolue.

const ASSET_BASE_URL = process.env.APP_URL || 'https://www.flowmerce-dz.com'

type IconKey = 'exchange' | 'repair' | 'reject' | 'clock' | 'note'

function iconImg(name: IconKey, size = 28): string {
  return `<img src="${ASSET_BASE_URL}/email-icons/${name}.png" alt="" width="${size}" height="${size}" style="display:inline-block;border:0;vertical-align:middle;" />`
}

// ── Config décision ML ────────────────────────────────────────────────────────

const DECISION_CONFIG: Record<string, {
  label:    string
  iconKey:  'exchange' | 'repair' | 'reject' | 'clock'
  accent:   string
  bg:       string
  bodyText: string
}> = {
  Exchange: {
    label:    'Échange accordé',
    iconKey:  'exchange',
    accent:   '#2563eb',
    bg:       '#eff6ff',
    bodyText: 'Votre demande de retour a été examinée et un <strong style="color:#2563eb">échange de produit</strong> a été accordé. Notre équipe vous contactera pour organiser le renvoi et la livraison du nouveau produit.',
  },
  Repair: {
    label:    'Réparation accordée',
    iconKey:  'repair',
    accent:   '#d97706',
    bg:       '#fffbeb',
    bodyText: 'Votre demande a été examinée et une <strong style="color:#d97706">réparation</strong> a été accordée. Vous recevrez prochainement les instructions pour nous faire parvenir le produit défectueux.',
  },
  Reject: {
    label:    'Demande non retenue',
    iconKey:  'reject',
    accent:   '#dc2626',
    bg:       '#fef2f2',
    bodyText: "Après examen de votre dossier, votre demande de retour n'a malheureusement pas pu être acceptée. Si vous pensez qu'il s'agit d'une erreur, n'hésitez pas à contacter notre support.",
  },
  // Remboursement : jamais une sortie ML, toujours une décision vendeur.
  // Pas d'icône dédiée sur disque — on réutilise 'clock' avec l'accent vert
  // de l'approbation.
  Refund: {
    label:    'Remboursement accordé',
    iconKey:  'clock',
    accent:   '#16a34a',
    bg:       '#f0fdf4',
    bodyText: 'Votre demande a été examinée et un <strong style="color:#16a34a">remboursement</strong> a été accordé. Notre équipe vous contactera prochainement pour convenir des modalités de versement.',
  },
  // Approbation sans décision explicite (statut approuvé, aucune résolution
  // enregistrée sur la réclamation).
  APPROVED: {
    label:    'Demande approuvée',
    iconKey:  'clock',
    accent:   '#16a34a',
    bg:       '#f0fdf4',
    bodyText: 'Votre demande de retour a été examinée et <strong style="color:#16a34a">approuvée</strong>. Notre équipe vous contactera prochainement pour la suite du traitement.',
  },
  // Soumission sans décision immédiate.
  PENDING: {
    label:    'En cours de traitement',
    iconKey:  'clock',
    accent:   '#6366f1',
    bg:       '#eef2ff',
    bodyText: "Votre demande de retour a bien été reçue et est en cours de traitement. Nous vous informerons dès qu'une décision sera prise.",
  },
  // Le marchand a passé la réclamation « en cours ».
  IN_PROGRESS: {
    label:    "En cours d'examen",
    iconKey:  'clock',
    accent:   '#6366f1',
    bg:       '#eef2ff',
    bodyText: "La boutique examine actuellement votre demande de retour. Nous vous informerons dès qu'une décision sera prise.",
  },
}

/** Changement de statut sans décision (PENDING, IN_PROGRESS). */
function isStatusUpdate(p: NotificationPayload): boolean {
  return p.status !== 'APPROVED' && p.status !== 'REJECTED'
}

/** Configuration affichée : le statut seul tant qu'aucune décision n'est rendue. */
function configFor(p: NotificationPayload) {
  const key = isStatusUpdate(p) ? p.status : (p.aiDecision ?? p.status)
  return DECISION_CONFIG[key] ?? DECISION_CONFIG['IN_PROGRESS']
}

/** Type d'envoi dans le journal des notifications. */
function notificationKind(p: NotificationPayload): 'CLAIM_RECEIVED' | 'DECISION' {
  return isStatusUpdate(p) ? 'CLAIM_RECEIVED' : 'DECISION'
}

// ── Builder HTML ──────────────────────────────────────────────────────────────

function buildEmailHtml(p: NotificationPayload): string {
  const cfg          = configFor(p)
  const statusUpdate = isStatusUpdate(p)
  const heading      = statusUpdate ? 'Suivi de votre réclamation' : 'Décision sur votre réclamation'
  const badgeLabel   = statusUpdate ? 'Statut' : 'Décision'

  // Valeurs dynamiques échappées avant insertion dans le HTML.
  const customerName = escapeHtml(p.customerName)
  const orderId      = escapeHtml(p.orderId)
  const note         = p.note?.trim() ? escapeHtml(p.note) : ''
  const category     = !statusUpdate && p.categoryCorrection
    ? escapeHtml(`Catégorie ${categoryCorrectionText(p.categoryCorrection)}`)
    : ''

  // Icône PNG dans un cercle coloré
  const decisionIcon = `
    <table cellpadding="0" cellspacing="0" style="margin:0 auto 8px;">
      <tr><td style="background:${cfg.accent}18;border-radius:50%;width:56px;height:56px;text-align:center;vertical-align:middle;padding:14px;">
        ${iconImg(cfg.iconKey, 28)}
      </td></tr>
    </table>`

  const noteBlock = note
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
         <tr>
           <td style="width:20px;vertical-align:top;padding-top:2px;">${iconImg('note', 15)}</td>
           <td style="padding-left:8px;background:#f8fafc;border-left:3px solid ${cfg.accent};border-radius:0 8px 8px 0;padding:12px 14px 12px 14px;">
             <p style="margin:0;font-size:13px;color:#475569;font-style:italic;">${note}</p>
           </td>
         </tr>
       </table>`
    : ''

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${heading}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">

<table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:40px 16px;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;">

  <!-- ── Logo header ─────────────────────────────────────────── -->
  <!-- Le logo PNG contient déjà son fond dégradé bleu.          -->
  <!-- On l'affiche directement sans div wrapper (pas de fond    -->
  <!-- supplémentaire = pas de fond noir parasite).              -->
  <tr><td style="padding:0 0 24px;text-align:center;">
    <img src="${ASSET_BASE_URL}/logo-mark.png"
         alt="Flowmerce" width="56" height="56"
         style="display:inline-block;border-radius:14px;border:0;" />
    <p style="margin:8px 0 0;font-size:17px;font-weight:700;color:#0f172a;letter-spacing:-0.3px;">Flowmerce</p>
  </td></tr>

  <!-- ── Card principale ── -->
  <tr><td style="background:#ffffff;border-radius:16px;box-shadow:0 1px 4px rgba(0,0,0,.08);overflow:hidden;">

    <!-- Bande top -->
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr><td style="height:4px;background:linear-gradient(90deg,#3b82f6,#06b6d4);font-size:0;">&nbsp;</td></tr>
    </table>

    <table width="100%" cellpadding="0" cellspacing="0">
      <tr><td style="padding:36px 40px 32px;">

        <!-- Titre -->
        <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#94a3b8;font-weight:600;">
          ${heading}
        </p>
        <p style="margin:0 0 28px;font-size:22px;font-weight:700;color:#0f172a;line-height:1.3;">
          Commande #${orderId}
        </p>

        <p style="margin:0 0 20px;font-size:15px;color:#475569;line-height:1.6;">
          Bonjour <strong style="color:#0f172a;">${customerName}</strong>,
        </p>

        <!-- Badge décision avec icône SVG Lucide -->
        <table width="100%" cellpadding="0" cellspacing="0"
          style="background:${cfg.bg};border:1.5px solid ${cfg.accent}28;border-radius:12px;margin:0 0 24px;">
          <tr><td style="padding:24px;text-align:center;">
            ${decisionIcon}
            <p style="margin:0 0 3px;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#94a3b8;font-weight:600;">${badgeLabel}</p>
            <p style="margin:0;font-size:18px;font-weight:700;color:${cfg.accent};">${cfg.label}</p>
          </td></tr>
        </table>

        <!-- Corps texte -->
        <p style="margin:0 0 24px;font-size:14px;color:#64748b;line-height:1.75;">
          ${cfg.bodyText}
        </p>

        ${noteBlock}

        <!-- Récap commande -->
        <table width="100%" cellpadding="0" cellspacing="0"
          style="border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;margin:0 0 28px;font-size:13px;">
          <tr style="background:#f8fafc;">
            <td style="padding:11px 16px;color:#94a3b8;font-weight:500;border-bottom:1px solid #e2e8f0;width:40%;">Commande</td>
            <td style="padding:11px 16px;color:#0f172a;font-weight:600;border-bottom:1px solid #e2e8f0;">#${orderId}</td>
          </tr>
          ${p.aiDecision ? `<tr>
            <td style="padding:11px 16px;color:#94a3b8;font-weight:500;">Décision</td>
            <td style="padding:11px 16px;font-weight:700;color:${cfg.accent};">${cfg.label}</td>
          </tr>` : ''}
          ${category ? `<tr>
            <td colspan="2" style="padding:11px 16px;color:#475569;border-top:1px solid #e2e8f0;">${category}</td>
          </tr>` : ''}
        </table>

      </td></tr>

      <!-- Pied de page -->
      <tr><td style="padding:16px 40px 20px;background:#f8fafc;border-top:1px solid #e2e8f0;text-align:center;">
        <p style="margin:0;font-size:11px;color:#94a3b8;">
          Propulsé par <strong style="color:#64748b;">Flowmerce</strong>
          &nbsp;·&nbsp; Gestion intelligente des retours
        </p>
        <p style="margin:8px 0 0;font-size:11px;color:#94a3b8;">
          ${NO_REPLY_FOOTER_HTML}
        </p>
      </td></tr>

    </table>
  </td></tr>

</table>
</td></tr>
</table>

</body>
</html>`
}

// ── Envoi email ───────────────────────────────────────────────────────────────

/**
 * Envoie l'e-mail de décision au client final.
 * En cas d'échec, l'erreur est loguée par `sendEmail` puis relancée.
 */
async function sendDecisionEmail(p: NotificationPayload): Promise<void> {
  const cfg     = configFor(p)
  const subject =
    p.status === 'PENDING'     ? `Votre demande de retour est en cours de traitement — Commande #${p.orderId}`
    : p.status === 'IN_PROGRESS' ? `Votre demande de retour est en cours d'examen — Commande #${p.orderId}`
    : p.aiDecision             ? `${cfg.label} — Commande #${p.orderId}`
    : `Mise à jour de votre retour — Commande #${p.orderId}`
  const kind = notificationKind(p)

  try {
    await sendEmail({
      to:      p.customerEmail,
      audience: 'customer',
      subject,
      html:    buildEmailHtml(p),
    })
  } catch (err) {
    await logNotification({
      claimId: p.claimId, channel: 'EMAIL', kind, recipient: 'CUSTOMER', ok: false,
      error: err instanceof NotificationsDisabledError ? NOTIFICATIONS_DISABLED : 'send_failed',
    })
    throw err
  }
  await logNotification({ claimId: p.claimId, channel: 'EMAIL', kind, recipient: 'CUSTOMER', ok: true })

  log.info('notification.email_sent', {
    decision: cfg.label, to: p.customerEmail, orderId: p.orderId,
  })
}

// ── WhatsApp ──────────────────────────────────────────────────────────────────
// Modèles approuvés chez Meta : lib/whatsapp/claim-templates.ts. Un envoi
// WhatsApp ne remplace jamais l'e-mail et n'en dépend pas.

async function sendDecisionWhatsApp(p: NotificationPayload): Promise<void> {
  // Seule une décision rendue est annoncée : « en cours » n'a pas de modèle.
  if (p.status !== 'APPROVED' && p.status !== 'REJECTED') return
  if (!p.customerPhone || !isWhatsAppConfigured()) return

  // Bouton « Détails » vers /mes-retours (lien personnel, sans expiration).
  // Réservé au modèle Meta dont le bouton a une adresse variable : activé par
  // WHATSAPP_DECISION_LINK_ENABLED une fois ce modèle approuvé. Sans lien, un
  // tel modèle serait refusé par Meta : on n'envoie alors pas le message.
  let buttonUrlParam: string | undefined
  if (env.WHATSAPP_DECISION_LINK_ENABLED) {
    const token = p.claimId ? await createHistoryLink(p.customerPhone, p.claimId).catch(() => null) : null
    if (!token) {
      log.warn('notification.decision_link_unavailable', { orderId: p.orderId })
      await logNotification({
        claimId: p.claimId, channel: 'WHATSAPP', kind: 'DECISION', recipient: 'CUSTOMER',
        ok: false, error: 'decision_link_unavailable',
      })
      return
    }
    buttonUrlParam = token
  }

  const res = await sendWhatsAppTemplate({
    to:         p.customerPhone,
    audience:   'customer',
    template:   CLAIM_DECISION_TEMPLATE.name,
    language:   CLAIM_DECISION_TEMPLATE.language,
    bodyParams: buildDecisionParams({
      customerName: p.customerName,
      orderId:      p.orderId,
      status:       p.status,
      decision:     p.aiDecision ?? null,
    }),
    ...(buttonUrlParam ? { buttonUrlParam } : {}),
  })
  await logNotification({
    claimId:           p.claimId,
    channel:           'WHATSAPP',
    kind:              'DECISION',
    recipient:         'CUSTOMER',
    ok:                res.ok,
    providerMessageId: res.ok ? res.messageId : null,
    error:             res.ok ? null : res.error,
  })
}

// ── Telegram ──────────────────────────────────────────────────────────────────
// Seulement aux conversations reliées à cette réclamation depuis le
// formulaire de retour (lib/telegram/links.ts). Ne dépend pas des autres canaux.
// « En cours de traitement » (PENDING) part à la soumission, avant que le
// client ait pu rejoindre le bot : il le découvre en le rejoignant, avec la
// bienvenue (lib/telegram/notify.ts, telegramWelcomeCustomer).

async function sendDecisionTelegram(p: NotificationPayload): Promise<void> {
  if (!p.claimId) return
  if (p.status === 'IN_PROGRESS') {
    await telegramNotifyCustomerStatus({
      claimId:      p.claimId,
      customerName: p.customerName,
      orderId:      p.orderId,
      status:       'IN_PROGRESS',
    })
    return
  }
  if (p.status !== 'APPROVED' && p.status !== 'REJECTED') return
  await telegramNotifyCustomerDecision({
    claimId:      p.claimId,
    customerName: p.customerName,
    orderId:      p.orderId,
    status:       p.status,
    decision:     p.aiDecision ?? null,
    note:         p.note ?? null,
  })
}

// ── Entrée publique ───────────────────────────────────────────────────────────

/**
 * Notifie le client (statut ou décision) : e-mail, WhatsApp et Telegram
 * en parallèle, sans dépendance entre eux. Ne lève jamais : un échec e-mail est
 * déjà logué par `sendEmail`, un échec WhatsApp ou Telegram l'est ici.
 */
export async function notifyCustomer(payload: NotificationPayload): Promise<void> {
  const [, whatsapp, telegram] = await Promise.allSettled([
    sendDecisionEmail(payload),
    sendDecisionWhatsApp(payload),
    sendDecisionTelegram(payload),
  ])
  if (whatsapp.status === 'rejected') {
    log.error('notification.whatsapp_error', { err: String(whatsapp.reason) })
  }
  if (telegram.status === 'rejected') {
    log.error('notification.telegram_error', { err: String(telegram.reason) })
  }
}

/**
 * Prévient le vendeur d'une nouvelle réclamation (WhatsApp `nouvelle_reclamation`).
 * Au mieux : ne lève jamais, la création de la réclamation n'en dépend pas.
 */
export async function notifyVendorNewClaim(c: {
  claimId:       string
  vendorId:      string
  orderId:       string
  customerName:  string
  returnReason?: string | null
  type?:         ClaimTypeValue | null
}): Promise<void> {
  if (!isWhatsAppConfigured()) return

  try {
    const vendor = await prisma.vendor.findUnique({
      where:  { id: c.vendorId },
      select: { phone: true },
    })
    if (!vendor?.phone) {
      log.warn('notification.vendor_phone_missing', { claimId: c.claimId, vendorId: c.vendorId })
      return
    }

    const res = await sendWhatsAppTemplate({
      to:         vendor.phone,
      audience:   'vendor',
      template:   NEW_CLAIM_TEMPLATE.name,
      language:   NEW_CLAIM_TEMPLATE.language,
      bodyParams: buildNewClaimParams(c),
    })
    await logNotification({
      claimId:           c.claimId,
      channel:           'WHATSAPP',
      kind:              'NEW_CLAIM',
      recipient:         'VENDOR',
      ok:                res.ok,
      providerMessageId: res.ok ? res.messageId : null,
      error:             res.ok ? null : res.error,
    })
  } catch (err) {
    log.error('notification.vendor_whatsapp_error', { claimId: c.claimId, err: String(err) })
  }
}
