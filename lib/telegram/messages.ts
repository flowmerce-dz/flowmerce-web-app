// lib/telegram/messages.ts — Flowmerce
//
// Textes des messages Telegram, en trois langues complètes, dans l'ordre
// arabe, anglais, français (comme les modèles WhatsApp). Ce qui ne dépend
// pas de la langue — date, message du vendeur, bouton, signature — n'est
// écrit qu'une fois, sous les trois blocs.
//
// Données minimales : les messages transitent par les serveurs de Telegram
// (pas de chiffrement de bout en bout pour un bot). Ni adresse, ni numéro,
// ni e-mail, ni photo : le détail reste derrière le bouton, sur Flowmerce.
//
// Toute valeur variable est échappée (HTML Telegram).

import type { ClaimTypeValue, VendorDecision } from '@/lib/constants'
import {
  DECISION_LABELS,
  TYPE_LABELS,
  reasonLabel,
  type Label,
} from '@/lib/whatsapp/claim-templates'
import { escapeTelegramHtml as esc, type TelegramBot, type TelegramButton } from './client'

export interface BuiltMessage {
  text:      string
  buttons?:  TelegramButton[]
  keyboard?: TelegramButton[][]
}

type Lang = keyof Label
const LANGS: Lang[] = ['ar', 'en', 'fr']

/** Longueur maximale reprise d'un texte libre (message du vendeur). */
const NOTE_MAX = 500

const STOP_HINT = '⏹ /stop — إيقاف الإشعارات · Stop notifications · Arrêter les notifications'

/**
 * Bouton « Menu » sous chaque notification : ouvre le menu du bot dans un
 * nouveau message et marque la notification « ouverte » dans le journal.
 */
export const MENU_CALLBACK = 'm'
const MENU_BUTTON: TelegramButton = { text: '🏠 القائمة · Menu', callback: MENU_CALLBACK }

function blocks(build: (lang: Lang) => (string | null)[]): string {
  return LANGS.map((lang) => build(lang).filter((l): l is string => l !== null).join('\n')).join('\n\n')
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName.trim()
}

/** 02/12/2026 14:32, heure d'Alger : lisible dans les trois langues. */
export function formatTelegramDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
    timeZone: 'Africa/Algiers',
  }).formatToParts(date)
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`
}

function signature(shop: string | null | undefined): string {
  return shop?.trim() ? `— ${esc(shop.trim())} · Flowmerce` : '— Flowmerce'
}

function shopNote(note: string | null | undefined): string | null {
  const clean = note?.replace(/\s+/g, ' ').trim()
  if (!clean) return null
  const cut = clean.length > NOTE_MAX ? `${clean.slice(0, NOTE_MAX)}…` : clean
  return `💬 « ${esc(cut)} »`
}

// ── Vendeur : nouvelle réclamation ───────────────────────────────────────────

const VENDOR_LABELS = {
  title:    { ar: 'مطالبة جديدة',            en: 'New claim',         fr: 'Nouvelle réclamation' },
  order:    { ar: 'الطلب',                   en: 'Order',             fr: 'Commande' },
  customer: { ar: 'العميل',                  en: 'Customer',          fr: 'Client' },
  product:  { ar: 'المنتج',                  en: 'Product',           fr: 'Produit' },
  reason:   { ar: 'السبب',                   en: 'Reason',            fr: 'Motif' },
  request:  { ar: 'الحل المطلوب',            en: 'Requested',         fr: 'Demande' },
  ai:       { ar: 'توصية الذكاء الاصطناعي',  en: 'AI recommendation', fr: 'Recommandation IA' },
  aiNone:   { ar: 'قيد التحليل',             en: 'analysis pending',  fr: 'analyse en attente' },
  auto:     { ar: 'تم تطبيق القرار تلقائياً', en: 'Decision applied automatically', fr: 'Décision appliquée automatiquement' },
} satisfies Record<string, Label>

const sep = (lang: Lang) => (lang === 'fr' ? ' : ' : ': ')

export function vendorNewClaimMessage(c: {
  claimUrl:      string
  shop:          string | null
  orderId:       string
  customerName:  string
  productName?:  string | null
  returnReason?: string | null
  type?:         ClaimTypeValue | null
  aiDecision?:   VendorDecision | null
  /** Confiance du modèle, entre 0 et 1. */
  aiScore?:      number | null
  autoApplied?:  boolean
  createdAt:     Date
}): BuiltMessage {
  const reason = c.returnReason?.trim() ? reasonLabel(c.returnReason, null) : null
  const type   = c.type ? TYPE_LABELS[c.type] : null
  const ai     = c.aiDecision ? DECISION_LABELS[c.aiDecision] : null
  const pct    = typeof c.aiScore === 'number' && Number.isFinite(c.aiScore)
    ? ` (${Math.round(c.aiScore * 100)}%)`
    : ''
  const L = VENDOR_LABELS

  const text = blocks((lang) => [
    `🆕 <b>${L.title[lang]}</b>`,
    `${L.order[lang]}${sep(lang)}<b>${esc(c.orderId)}</b>`,
    `${L.customer[lang]}${sep(lang)}${esc(c.customerName)}`,
    c.productName?.trim() ? `${L.product[lang]}${sep(lang)}${esc(c.productName.trim())}` : null,
    reason ? `${L.reason[lang]}${sep(lang)}${esc(reason[lang])}` : null,
    type ? `${L.request[lang]}${sep(lang)}${type[lang]}` : null,
    `${L.ai[lang]}${sep(lang)}${ai ? `${ai[lang]}${pct}` : L.aiNone[lang]}`,
    c.autoApplied ? `⚡ ${L.auto[lang]}` : null,
  ]) + `\n\n🕒 ${formatTelegramDate(c.createdAt)}\n${signature(c.shop)}`

  return { text, buttons: [{ text: 'مراجعة · Review · Examiner', url: c.claimUrl }, MENU_BUTTON] }
}

// ── Client : salutation ──────────────────────────────────────────────────────

const HELLO: Label = { ar: 'مرحباً', en: 'Hello', fr: 'Bonjour' }

function greeting(lang: Lang, name: string): string {
  // Virgule arabe « ، » pour le bloc arabe.
  return `${HELLO[lang]} ${esc(firstName(name))}${lang === 'ar' ? '،' : ','}`
}

// ── Client : décision ────────────────────────────────────────────────────────

type DecisionKey = VendorDecision | 'APPROVED'

const DECISION_TEXT: Record<DecisionKey, { emoji: string; title: Label; next: Label }> = {
  Exchange: {
    emoji: '✅',
    title: { ar: 'تمت الموافقة على الاستبدال', en: 'Exchange approved', fr: 'Échange accordé' },
    next:  {
      ar: 'سيتواصل معكم فريق المتجر لترتيب إرجاع المنتج وتسليم البديل.',
      en: 'The shop’s team will contact you to arrange the return and the replacement.',
      fr: 'L’équipe de la boutique vous contactera pour organiser le renvoi du produit et la livraison de son remplacement.',
    },
  },
  Repair: {
    emoji: '🔧',
    title: { ar: 'تمت الموافقة على الإصلاح', en: 'Repair approved', fr: 'Réparation accordée' },
    next:  {
      ar: 'ستصلكم قريباً تعليمات إرسال المنتج للإصلاح.',
      en: 'You will soon receive instructions to send the product for repair.',
      fr: 'Vous recevrez prochainement les instructions pour envoyer le produit en réparation.',
    },
  },
  Refund: {
    emoji: '💳',
    title: { ar: 'تمت الموافقة على استرداد المبلغ', en: 'Refund approved', fr: 'Remboursement accordé' },
    next:  {
      ar: 'سيتواصل معكم فريق المتجر لترتيب استرداد المبلغ.',
      en: 'The shop’s team will contact you to arrange your refund.',
      fr: 'L’équipe de la boutique vous contactera pour organiser votre remboursement.',
    },
  },
  APPROVED: {
    emoji: '✅',
    title: { ar: 'تمت الموافقة على طلبكم', en: 'Claim approved', fr: 'Demande acceptée' },
    next:  {
      ar: 'سيتواصل معكم فريق المتجر قريباً لمتابعة الطلب.',
      en: 'The shop’s team will contact you shortly about the next steps.',
      fr: 'L’équipe de la boutique vous contactera prochainement pour la suite.',
    },
  },
  Reject: {
    emoji: '❌',
    title: { ar: 'لم يتم قبول طلبكم', en: 'Claim not accepted', fr: 'Demande non retenue' },
    next:  {
      ar: 'إذا كنتم تعتقدون أن هناك خطأ، يرجى التواصل مع المتجر.',
      en: 'If you believe this is a mistake, please contact the shop.',
      fr: 'Si vous pensez qu’il s’agit d’une erreur, contactez la boutique.',
    },
  },
}

const DECISION_WORD: Label = { ar: 'القرار', en: 'Decision', fr: 'Décision' }

/** Même règle que WhatsApp : le statut fait foi sur la décision portée. */
export function decisionKey(status: 'APPROVED' | 'REJECTED', decision: VendorDecision | null | undefined): DecisionKey {
  if (status === 'REJECTED') return 'Reject'
  return decision && decision !== 'Reject' ? decision : 'APPROVED'
}

/** Titre de la décision dans une langue (menu du bot). */
export function decisionTitle(
  status: 'APPROVED' | 'REJECTED',
  decision: VendorDecision | null | undefined,
  lang: Lang,
): { emoji: string; title: string } {
  const d = DECISION_TEXT[decisionKey(status, decision)]
  return { emoji: d.emoji, title: d.title[lang] }
}

export function customerDecisionMessage(c: {
  shop:         string | null
  orderId:      string
  customerName: string
  status:       'APPROVED' | 'REJECTED'
  decision?:    VendorDecision | null
  note?:        string | null
}): BuiltMessage {
  const d     = DECISION_TEXT[decisionKey(c.status, c.decision)]
  const order = `<b>${esc(c.orderId)}</b>`
  const intro: Label = {
    ar: `تمت دراسة مطالبتكم للطلب ${order}.`,
    en: `Your claim for order ${order} has been reviewed.`,
    fr: `Votre réclamation pour la commande ${order} a été examinée.`,
  }

  const note = shopNote(c.note)
  const text = blocks((lang) => [
    greeting(lang, c.customerName),
    intro[lang],
    `${d.emoji} <b>${DECISION_WORD[lang]}${sep(lang)}${d.title[lang]}</b>`,
    d.next[lang],
  ]) + `${note ? `\n\n${note}` : ''}\n\n${signature(c.shop)}`

  return { text, buttons: [MENU_BUTTON] }
}

// ── Opérations logistiques (transporteur) ───────────────────────────────────

/** Type d'opération logistique (miroir de l'enum Prisma DeliveryOperationType). */
export type LogisticsOperationType = 'EXCHANGE' | 'REFUND' | 'REPAIR_PICKUP' | 'REPAIR_RESEND'

const fmtDa = (amount: number) => `${amount.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} DA`

const LOGISTICS_CREATED_TEXT: Record<LogisticsOperationType, (amount: string | null) => Label> = {
  EXCHANGE: (amount) => ({
    ar: `🔄 سيقوم عون التوصيل بتسليمكم المنتج الجديد. يرجى تسليمه المنتج القديم.${amount ? ` المبلغ المطلوب عند الاستلام: <b>${amount}</b>.` : ''}`,
    en: `🔄 A courier will deliver your new product. Please hand the old product to the courier.${amount ? ` Amount to pay on delivery: <b>${amount}</b>.` : ''}`,
    fr: `🔄 Un livreur va vous apporter le nouveau produit. Remettez l’ancien produit au livreur.${amount ? ` Montant à régler à la livraison : <b>${amount}</b>.` : ''}`,
  }),
  REFUND: (amount) => ({
    ar: `💸 سيمر عون التوصيل لاسترجاع المنتج. سلّموه المنتج${amount ? ` وسيعيد لكم <b>${amount}</b>` : ''}.`,
    en: `💸 A courier will come to collect the product. Hand it over${amount ? ` and the courier will give you back <b>${amount}</b>` : ''}.`,
    fr: `💸 Un livreur va passer récupérer le produit. Remettez-le-lui${amount ? ` : le livreur vous rendra <b>${amount}</b>` : ''}.`,
  }),
  REPAIR_PICKUP: () => ({
    ar: '🛠 سيمر عون التوصيل لاسترجاع المنتج من أجل إصلاحه. يرجى تسليمه المنتج.',
    en: '🛠 A courier will come to collect the product for repair. Please hand it over.',
    fr: '🛠 Un livreur va passer récupérer le produit pour réparation. Remettez-le-lui.',
  }),
  REPAIR_RESEND: (amount) => ({
    ar: `📦 منتجكم المُصلَح في الطريق إليكم.${amount ? ` المبلغ المطلوب عند الاستلام: <b>${amount}</b>.` : ''}`,
    en: `📦 Your repaired product is on its way.${amount ? ` Amount to pay on delivery: <b>${amount}</b>.` : ''}`,
    fr: `📦 Votre produit réparé est en route.${amount ? ` Montant à régler à la livraison : <b>${amount}</b>.` : ''}`,
  }),
}

const LOGISTICS_COMPLETED_TEXT: Record<Exclude<LogisticsOperationType, 'REPAIR_PICKUP'>, Label> = {
  EXCHANGE:      { ar: '✅ تم إنهاء الاستبدال.', en: '✅ Your exchange is complete.', fr: '✅ Votre échange est terminé.' },
  REFUND:        { ar: '✅ تم إنهاء الاسترجاع المالي.', en: '✅ Your refund is complete.', fr: '✅ Votre remboursement est terminé.' },
  REPAIR_RESEND: { ar: '✅ تم تسليم منتجكم المُصلَح. انتهى الإصلاح.', en: '✅ Your repaired product has been delivered. The repair is complete.', fr: '✅ Votre produit réparé vous a été livré. La réparation est terminée.' },
}

// Colis créé en point relais (stop desk) : le client va le retirer, aucun livreur
// ne passe. `desk` : point relais choisi par le marchand (déjà échappé) ; null :
// inconnu, le client le demande à la boutique.
const PICKUP_DESK_TEXT = (desk: string | null): Label => desk
  ? {
      ar: `📍 نقطة الاستلام: <b>${desk}</b>.`,
      en: `📍 Pickup point: <b>${desk}</b>.`,
      fr: `📍 Point relais : <b>${desk}</b>.`,
    }
  : {
      ar: '📍 اطلبوا من المتجر عنوان نقطة الاستلام.',
      en: '📍 Ask the shop for the address of the pickup point.',
      fr: '📍 Demandez à la boutique l’adresse du point relais.',
    }

const LOGISTICS_CREATED_STOPDESK_TEXT: Record<'EXCHANGE' | 'REPAIR_RESEND', (amount: string | null, desk: string | null) => Label> = {
  EXCHANGE: (amount, desk) => ({
    ar: `🔄 سيُرسَل منتجكم الجديد إلى نقطة استلام، حيث تأتون لاستلامه. أحضروا المنتج القديم عند الاستلام.${amount ? ` المبلغ المطلوب عند الاستلام: <b>${amount}</b>.` : ''}\n${PICKUP_DESK_TEXT(desk).ar}`,
    en: `🔄 Your new product will be sent to a pickup point, where you will collect it. Bring the old product when you pick it up.${amount ? ` Amount to pay at pickup: <b>${amount}</b>.` : ''}\n${PICKUP_DESK_TEXT(desk).en}`,
    fr: `🔄 Votre nouveau produit va être envoyé en point relais, où vous viendrez le retirer. Apportez l’ancien produit lors du retrait.${amount ? ` Montant à régler au retrait : <b>${amount}</b>.` : ''}\n${PICKUP_DESK_TEXT(desk).fr}`,
  }),
  REPAIR_RESEND: (amount, desk) => ({
    ar: `📦 سيُرسَل منتجكم المُصلَح إلى نقطة استلام، حيث تأتون لاستلامه.${amount ? ` المبلغ المطلوب عند الاستلام: <b>${amount}</b>.` : ''}\n${PICKUP_DESK_TEXT(desk).ar}`,
    en: `📦 Your repaired product will be sent to a pickup point, where you will collect it.${amount ? ` Amount to pay at pickup: <b>${amount}</b>.` : ''}\n${PICKUP_DESK_TEXT(desk).en}`,
    fr: `📦 Votre produit réparé va être envoyé en point relais, où vous viendrez le retirer.${amount ? ` Montant à régler au retrait : <b>${amount}</b>.` : ''}\n${PICKUP_DESK_TEXT(desk).fr}`,
  }),
}

// Remboursement avec enlèvement : le livreur récupère le produit, la boutique
// rembourse elle-même (colis + étape du marchand, ex. Ecotrack).
const LOGISTICS_CREATED_REFUND_BY_SHOP_TEXT = (amount: string | null): Label => ({
  ar: `💸 سيمر عون التوصيل لاسترجاع المنتج. سلّموه المنتج. سيعيد لكم المتجر${amount ? ` <b>${amount}</b>` : ' المبلغ'} بنفسه عند استلامه.`,
  en: `💸 A courier will come to collect the product. Hand it over. The shop will refund you${amount ? ` <b>${amount}</b>` : ''} itself once it receives it.`,
  fr: `💸 Un livreur va passer récupérer le produit. Remettez-le-lui. La boutique vous remboursera${amount ? ` <b>${amount}</b>` : ''} elle-même à sa réception.`,
})

// Réparation où le client envoie lui-même le produit (étape manuelle, ex. MDM) :
// aucun livreur ne passe, frais d'envoi à la charge du client.
const LOGISTICS_CREATED_REPAIR_BY_CUSTOMER_TEXT: Label = {
  ar: '🛠 أرسلوا المنتج بأنفسكم إلى المتجر عبر شركة النقل التي تختارونها. مصاريف الإرسال على عاتقكم. تواصلوا مع المتجر إن لم يكن لديكم عنوانه.',
  en: '🛠 Please send the product to the shop yourself, with the carrier of your choice. Shipping costs are at your expense. Contact the shop if you do not have its address.',
  fr: '🛠 Envoyez vous-même le produit à la boutique, avec le transporteur de votre choix. Les frais d’envoi sont à votre charge. Contactez la boutique si vous n’avez pas son adresse.',
}

// Remboursement fait par le marchand lui-même (étape manuelle).
const LOGISTICS_REFUND_PAID_TEXT: Label = {
  ar: '✅ قام المتجر بإرجاع المبلغ لكم.',
  en: '✅ The shop has refunded you.',
  fr: '✅ La boutique a effectué votre remboursement.',
}

const TRACKING_WORD: Label = { ar: 'رقم التتبع', en: 'Tracking number', fr: 'N° de suivi' }

/** Client : opération créée chez le transporteur, ou terminée. */
export function customerLogisticsMessage(c: {
  shop:           string | null
  orderId:        string
  customerName:   string
  type:           LogisticsOperationType
  event:          'created' | 'completed'
  trackingNumber: string | null
  amount:         number
  /** Colis créé en point relais (le client va le retirer). */
  stopdesk?:      boolean
  /** Point relais où retirer le colis (texte brut) ; null ou absent : inconnu. */
  desk?:          string | null
  /** Étape faite par le marchand lui-même (ex. remboursement en main propre). */
  manual?:        boolean
  /** Réparation : le client envoie lui-même le produit (ex. MDM), aucun livreur ne passe. */
  customerShips?: boolean
}): BuiltMessage {
  const order  = `<b>${esc(c.orderId)}</b>`
  const amount = c.amount > 0 ? fmtDa(c.amount) : null
  const intro: Label = {
    ar: `بخصوص طلب الإرجاع للطلبية ${order}:`,
    en: `About your return request for order ${order}:`,
    fr: `Au sujet de votre demande de retour pour la commande ${order} :`,
  }
  const body = (lang: Lang) => {
    if (c.event === 'created') {
      if (c.manual && c.type === 'REFUND') return LOGISTICS_CREATED_REFUND_BY_SHOP_TEXT(amount)[lang]
      if (c.customerShips && c.type === 'REPAIR_PICKUP') return LOGISTICS_CREATED_REPAIR_BY_CUSTOMER_TEXT[lang]
      return c.stopdesk && (c.type === 'EXCHANGE' || c.type === 'REPAIR_RESEND')
        ? LOGISTICS_CREATED_STOPDESK_TEXT[c.type](amount, c.desk ? esc(c.desk) : null)[lang]
        : LOGISTICS_CREATED_TEXT[c.type](amount)[lang]
    }
    if (c.type === 'REPAIR_PICKUP') return null
    return c.manual && c.type === 'REFUND' ? LOGISTICS_REFUND_PAID_TEXT[lang] : LOGISTICS_COMPLETED_TEXT[c.type][lang]
  }
  const tracking = c.trackingNumber ? `<code>${esc(c.trackingNumber)}</code>` : null

  const text = blocks((lang) => [
    greeting(lang, c.customerName),
    intro[lang],
    body(lang),
    tracking ? `${TRACKING_WORD[lang]}${sep(lang)}${tracking}` : null,
  ]) + `\n\n${signature(c.shop)}`
  return { text, buttons: [MENU_BUTTON] }
}

/** Marchand : échec de livraison d'une opération (colis passé en retour). */
export function vendorLogisticsFailedMessage(c: {
  orderId:        string
  type:           LogisticsOperationType
  trackingNumber: string | null
  url:            string
  /** Nom du transporteur ; ZR Express par défaut. */
  carrier?:       string
}): BuiltMessage {
  const what: Record<LogisticsOperationType, string> = {
    EXCHANGE:      'l’échange',
    REFUND:        'le remboursement',
    REPAIR_PICKUP: 'la récupération pour réparation',
    REPAIR_RESEND: 'le renvoi après réparation',
  }
  // Remboursement, récupération : aucun colis n'allait vers le client.
  const pickup = c.type === 'REFUND' || c.type === 'REPAIR_PICKUP'
  const tracking = c.trackingNumber ? ` (<code>${esc(c.trackingNumber)}</code>)` : ''
  const text = (pickup
    ? [
        `⚠️ <b>Récupération échouée</b>`,
        `Commande <b>${esc(c.orderId)}</b> : ${c.type === 'REFUND' ? 'la récupération pour remboursement' : what[c.type]}${tracking} n’a pas abouti chez ${esc(c.carrier ?? 'ZR Express')} (échec ou annulation). Le produit n’a pas été récupéré.`,
      ]
    : [
        `⚠️ <b>Échec de livraison</b>`,
        `Commande <b>${esc(c.orderId)}</b> : le colis de ${what[c.type]}${tracking} est passé en retour chez ${esc(c.carrier ?? 'ZR Express')}.`,
      ]).join('\n')
  return { text, buttons: [{ text: 'Ouvrir la réclamation', url: c.url }] }
}

// ── Client : statut de la demande (sans décision) ────────────────────────────

/**
 * Statut d'une demande pas encore tranchée :
 *   PENDING     — reçue, en cours de traitement (aucune décision immédiate) ;
 *   IN_PROGRESS — le marchand l'a passée « en cours d'examen ».
 */
export type CustomerOpenStatus = 'PENDING' | 'IN_PROGRESS'

const STATUS_TEXT: Record<CustomerOpenStatus, { emoji: string; title: Label }> = {
  PENDING: {
    emoji: '📥',
    title: { ar: 'قيد المعالجة', en: 'Being processed', fr: 'En cours de traitement' },
  },
  IN_PROGRESS: {
    emoji: '🔎',
    title: { ar: 'قيد الدراسة من طرف المتجر', en: 'Under review by the shop', fr: 'En cours d’examen par la boutique' },
  },
}

const STATUS_WORD: Label = { ar: 'الحالة', en: 'Status', fr: 'Statut' }

const STATUS_NEXT: Label = {
  ar: 'سنرسل لكم القرار هنا فور صدوره.',
  en: 'We will send you the decision here as soon as it is made.',
  fr: 'Nous vous enverrons la décision ici dès qu’elle sera prise.',
}

/**
 * `welcome` : le client vient de rejoindre le bot client (bienvenue + statut).
 * Sinon : le statut de sa demande vient de changer.
 */
export function customerStatusMessage(c: {
  shop:         string | null
  orderId:      string
  customerName: string
  status:       CustomerOpenStatus
  welcome?:     boolean
}): BuiltMessage {
  const s     = STATUS_TEXT[c.status]
  const order = `<b>${esc(c.orderId)}</b>`
  const intro: Label = c.welcome
    ? {
        ar: `👋 مرحباً بكم! ستتابعون هنا طلب الإرجاع الخاص بالطلبية ${order}.`,
        en: `👋 Welcome! You will follow your return request for order ${order} here.`,
        fr: `👋 Bienvenue ! Vous suivrez ici votre demande de retour pour la commande ${order}.`,
      }
    : {
        ar: `تم تحديث حالة طلب الإرجاع الخاص بالطلبية ${order}.`,
        en: `The status of your return request for order ${order} has been updated.`,
        fr: `Le statut de votre demande de retour pour la commande ${order} a été mis à jour.`,
      }

  const text = blocks((lang) => [
    greeting(lang, c.customerName),
    intro[lang],
    `${s.emoji} <b>${STATUS_WORD[lang]}${sep(lang)}${s.title[lang]}</b>`,
    STATUS_NEXT[lang],
  ]) + `

${signature(c.shop)}${c.welcome ? `
${STOP_HINT}` : ''}`

  return { text, buttons: [MENU_BUTTON] }
}

// ── Vendeur : résumé du matin ────────────────────────────────────────────────

export function vendorDailySummaryMessage(c: {
  shop:     string | null
  /** Jour résumé (la veille), AAAA-MM-JJ. */
  day:      string
  received: number
  approved: number
  rejected: number
  /** À traiter maintenant, toutes dates confondues. */
  pending:  number
}): BuiltMessage {
  const [y, mo, d] = c.day.split('-')
  const date = `${d}/${mo}/${y}`
  const L = {
    title:    { ar: 'ملخص الأمس',        en: 'Yesterday’s summary', fr: 'Résumé d’hier' },
    received: { ar: 'مطالبات جديدة',     en: 'New claims',          fr: 'Nouvelles réclamations' },
    approved: { ar: 'مقبولة',            en: 'Approved',            fr: 'Acceptées' },
    rejected: { ar: 'مرفوضة',            en: 'Rejected',            fr: 'Refusées' },
    pending:  { ar: 'قيد الانتظار الآن', en: 'Pending now',         fr: 'En attente maintenant' },
  } satisfies Record<string, Label>

  const text = blocks((lang) => [
    `🌅 <b>${L.title[lang]}</b> · ${date}`,
    `${L.received[lang]}${sep(lang)}${c.received}`,
    `${L.approved[lang]}${sep(lang)}${c.approved} · ${L.rejected[lang]}${sep(lang)}${c.rejected}`,
    `${c.pending > 0 ? '📥' : '✨'} ${L.pending[lang]}${sep(lang)}${c.pending}`,
  ]) + `\n\n${signature(c.shop)}`

  return {
    text,
    keyboard: [[
      { text: '📥 قيد الانتظار · Pending · En attente', callback: 'vp:0' },
      MENU_BUTTON,
    ]],
  }
}

// ── Liaison et commandes ─────────────────────────────────────────────────────

export function vendorLinkedMessage(shop: string | null): BuiltMessage {
  const name = shop?.trim() ? esc(shop.trim()) : 'Flowmerce'
  const text = blocks((lang) => [
    {
      ar: `✅ تم ربط Telegram بحساب ${name}.`,
      en: `✅ Telegram is now connected to ${name}.`,
      fr: `✅ Telegram est connecté au compte ${name}.`,
    }[lang],
    {
      ar: 'ستصلكم هنا كل مطالبة جديدة.',
      en: 'Every new claim will be sent to you here.',
      fr: 'Chaque nouvelle réclamation vous sera envoyée ici.',
    }[lang],
  ]) + `\n\n${STOP_HINT}`
  return { text, buttons: [MENU_BUTTON] }
}

export function invalidLinkMessage(bot: TelegramBot): BuiltMessage {
  const where: Label = bot === 'vendor'
    ? {
        ar: 'اطلبوا رابطاً جديداً من لوحة تحكم Flowmerce (الإشعارات).',
        en: 'Get a new link from your Flowmerce dashboard (Notifications).',
        fr: 'Obtenez un nouveau lien depuis votre tableau de bord Flowmerce (Notifications).',
      }
    : {
        ar: 'يُعرض الرابط بعد إرسال طلب الإرجاع، وهو صالح لمدة 30 دقيقة.',
        en: 'The link is shown after you submit your return request and is valid for 30 minutes.',
        fr: 'Le lien s’affiche après l’envoi de votre demande de retour et reste valable 30 minutes.',
      }
  const text = blocks((lang) => [
    {
      ar: '⚠️ هذا الرابط غير صالح أو انتهت صلاحيته.',
      en: '⚠️ This link is invalid or has expired.',
      fr: '⚠️ Ce lien est invalide ou a expiré.',
    }[lang],
    where[lang],
  ])
  return { text }
}

export function welcomeMessage(bot: TelegramBot): BuiltMessage {
  const lines: [Label, Label] = bot === 'vendor'
    ? [
        {
          ar: '👋 يرسل Flowmerce هنا إشعارات المطالبات الجديدة لمتجركم.',
          en: '👋 Flowmerce sends your shop’s new claim notifications here.',
          fr: '👋 Flowmerce envoie ici les nouvelles réclamations de votre boutique.',
        },
        {
          ar: 'لتفعيلها، استخدموا زر Telegram في لوحة تحكم Flowmerce (الإشعارات).',
          en: 'To enable them, use the Telegram button in your Flowmerce dashboard (Notifications).',
          fr: 'Pour les activer, utilisez le bouton Telegram de votre tableau de bord Flowmerce (Notifications).',
        },
      ]
    : [
        {
          ar: '👋 يرسل Flowmerce هنا قرار طلب الإرجاع الخاص بكم.',
          en: '👋 Flowmerce sends the decision on your return request here.',
          fr: '👋 Flowmerce envoie ici la décision sur votre demande de retour.',
        },
        {
          ar: 'لتفعيله، استخدموا زر « متابعة على Telegram » بعد إرسال طلبكم.',
          en: 'To enable it, use the “Follow on Telegram” button after submitting your request.',
          fr: 'Pour l’activer, utilisez le bouton « Suivre sur Telegram » après l’envoi de votre demande.',
        },
      ]
  const text = blocks((lang) => lines.map((l) => l[lang]))
  return { text }
}

export function stoppedMessage(): BuiltMessage {
  const text = blocks((lang) => [
    {
      ar: '⏹ تم إيقاف الإشعارات. لن تصلكم رسائل أخرى هنا.',
      en: '⏹ Notifications stopped. You will not receive any more messages here.',
      fr: '⏹ Notifications arrêtées. Vous ne recevrez plus de messages ici.',
    }[lang],
    {
      ar: 'يمكنكم إعادة الربط في أي وقت من Flowmerce.',
      en: 'You can reconnect at any time from Flowmerce.',
      fr: 'Vous pouvez vous reconnecter à tout moment depuis Flowmerce.',
    }[lang],
  ])
  return { text }
}

export function helpMessage(): BuiltMessage {
  const text = blocks((lang) => [
    {
      ar: 'ℹ️ هذا البوت يرسل الإشعارات فقط ولا يقرأ الرسائل.',
      en: 'ℹ️ This bot only sends notifications and does not read messages.',
      fr: 'ℹ️ Ce bot envoie uniquement des notifications et ne lit pas les messages.',
    }[lang],
  ]) + `\n\n${STOP_HINT}`
  return { text, buttons: [MENU_BUTTON] }
}
