// lib/partners/applications.ts — Flowmerce
//
// Candidatures « Devenir partenaire » (/devenir-partenaire).
//
// Une candidature n'ouvre aucun accès : elle est enregistrée, l'équipe est
// alertée par e-mail (boîte Flowmerce) et le candidat reçoit un accusé de
// réception en arabe, anglais et français. Chaque envoi est indépendant :
// l'échec de l'un n'empêche ni l'autre, ni l'enregistrement.

import { z } from 'zod'
import type { PartnerApplication, PartnerApplicationStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { env } from '@/lib/env'
import { log } from '@/lib/logger'
import { escapeHtml, NO_REPLY_FOOTER_BY_LANG, sendEmail } from '@/lib/email'
import { TEAM_INBOX } from './mail'

export const SHOP_COUNTS  = ['1-10', '11-50', '51-200', '200+'] as const
export const TECHNOLOGIES = ['shopify', 'woocommerce', 'prestashop', 'magento', 'custom', 'other'] as const

/** Libellés de l'admin (non traduit). */
export const TECHNOLOGY_LABELS: Record<(typeof TECHNOLOGIES)[number], string> = {
  shopify:     'Shopify',
  woocommerce: 'WooCommerce',
  prestashop:  'PrestaShop',
  magento:     'Magento',
  custom:      'Développement sur mesure',
  other:       'Autre',
}

export const APPLICATION_STATUS_LABELS: Record<PartnerApplicationStatus, string> = {
  NEW:       'Nouvelle',
  CONTACTED: 'Contactée',
  ACCEPTED:  'Acceptée',
  DECLINED:  'Refusée',
}

const HTML_RE = /<[^>]*>/

export interface ApplicationErrors {
  required:    string
  emailInvalid: string
  urlInvalid:  string
  phoneInvalid: string
  messageShort: string
  html:        string
}

export const APPLICATION_ERRORS: ApplicationErrors = {
  required:     'Veuillez remplir tous les champs obligatoires.',
  emailInvalid: 'Adresse e-mail invalide',
  urlInvalid:   'Adresse du site invalide',
  phoneInvalid: 'Numéro de téléphone invalide',
  messageShort: 'Décrivez votre projet en 20 caractères minimum.',
  html:         'Le HTML n’est pas autorisé.',
}

/** Schéma du formulaire. */
export function applicationSchema(e: ApplicationErrors = APPLICATION_ERRORS) {
  const text = (max: number) =>
    z.string().trim().min(2, e.required).max(max).refine((v) => !HTML_RE.test(v), e.html)
  return z.object({
    companyName:  text(160),
    platformName: text(160),
    website: z.string().trim().max(300)
      .transform((v) => (/^https?:\/\//i.test(v) ? v : `https://${v}`))
      .refine((v) => {
        try {
          const u = new URL(v)
          return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.')
        } catch { return false }
      }, e.urlInvalid),
    contactName:  text(120),
    email:        z.string().trim().toLowerCase().email(e.emailInvalid).max(200),
    phone: z.string().trim().max(30)
      .refine((v) => v === '' || /^\+?[0-9 ().-]{6,30}$/.test(v), e.phoneInvalid)
      .optional(),
    shopCount:  z.enum(SHOP_COUNTS, { message: e.required }),
    technology: z.enum(TECHNOLOGIES, { message: e.required }),
    message: z.string().trim().min(20, e.messageShort).max(4000).refine((v) => !HTML_RE.test(v), e.html),
    website_confirm: z.string().optional(), // piège à bots, doit rester vide
  })
}

export type ApplicationInput = z.infer<ReturnType<typeof applicationSchema>>

function baseUrl(): string {
  return env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')
}

// ── Enregistrement ───────────────────────────────────────────────────────────

export async function createPartnerApplication(input: ApplicationInput): Promise<PartnerApplication> {
  const application = await prisma.partnerApplication.create({
    data: {
      companyName:  input.companyName,
      platformName: input.platformName,
      website:      input.website,
      contactName:  input.contactName,
      email:        input.email,
      phone:        input.phone || null,
      shopCount:    input.shopCount,
      technology:   input.technology,
      message:      input.message,
      // Formulaire en français ; colonne prête pour une interface multilingue.
      locale:       'fr',
    },
  })
  log.info('partner_application.created', { id: application.id })

  await Promise.allSettled([
    sendApplicantAck(application),
    sendAdminEmail(application),
  ])
  return application
}

// ── Accusé de réception (trois langues) ──────────────────────────────────────

async function sendApplicantAck(a: PartnerApplication): Promise<void> {
  try {
    const docs = `${baseUrl()}/docs/developpeurs/partenaires`
    const first = a.contactName.split(/\s+/)[0]
    const paragraphs = [
      {
        dir: 'rtl', lang: 'ar', footer: NO_REPLY_FOOTER_BY_LANG.ar,
        lines: [
          `مرحباً ${first}،`,
          `شكراً لاهتمامكم بالشراكة مع Flowmerce. لقد استلمنا طلب ${a.platformName}.`,
          'سيتواصل معكم فريقنا قريباً. يمكنكم في الأثناء الاطلاع على دليل ربط المنصات:',
        ],
      },
      {
        dir: 'ltr', lang: 'en', footer: NO_REPLY_FOOTER_BY_LANG.en,
        lines: [
          `Hello ${first},`,
          `Thank you for your interest in partnering with Flowmerce. We have received the application for ${a.platformName}.`,
          'Our team will contact you shortly. In the meantime, you can read the platform integration guide:',
        ],
      },
      {
        dir: 'ltr', lang: 'fr', footer: NO_REPLY_FOOTER_BY_LANG.fr,
        lines: [
          `Bonjour ${first},`,
          `Merci de votre intérêt pour un partenariat avec Flowmerce. Nous avons bien reçu la candidature de ${a.platformName}.`,
          'Notre équipe vous contactera prochainement. En attendant, vous pouvez consulter le guide de connexion des plateformes :',
        ],
      },
    ]

    const text = paragraphs.map((p) => [...p.lines, docs, '', ...p.footer].join('\n')).join('\n\n')
    const html = `<!DOCTYPE html>
<html lang="fr"><body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;">
<tr><td style="padding:28px;">
${paragraphs.map((p) => `<div dir="${p.dir}" lang="${p.lang}" style="margin:0 0 22px;font-size:14px;line-height:1.6;">
${p.lines.map((l) => `<p style="margin:0 0 6px;">${escapeHtml(l)}</p>`).join('')}
<p style="margin:0;"><a href="${escapeHtml(docs)}" style="color:#2563eb;">${escapeHtml(docs)}</a></p>
<p style="margin:12px 0 0;font-size:12px;line-height:1.6;color:#71717a;">${p.footer.map((l) => escapeHtml(l)).join('<br>')}</p>
</div>`).join('\n')}
<p style="margin:0;font-size:12px;color:#71717a;">— Flowmerce</p>
</td></tr></table></body></html>`

    await sendEmail({
      replyTo: `"Flowmerce" <${TEAM_INBOX}>`,
      to:      a.email,
      // Candidat partenaire, contact professionnel : jamais un client final.
      audience: 'vendor',
      subject: 'Flowmerce · طلب شراكة · Partnership application · Candidature partenaire',
      text,
      html,
    })
  } catch (err) {
    log.error('partner_application.ack_error', { err: err instanceof Error ? err.name : 'unknown' })
  }
}

// ── Alerte de l'équipe ───────────────────────────────────────────────────────

function adminUrl(a: PartnerApplication): string {
  return `${baseUrl()}/admin/partenaires/demandes/${a.id}`
}

async function sendAdminEmail(a: PartnerApplication): Promise<void> {
  try {
    const rows: [string, string][] = [
      ['Entreprise',   a.companyName],
      ['Plateforme',   a.platformName],
      ['Site',         a.website],
      ['Contact',      a.contactName],
      ['E-mail',       a.email],
      ['Téléphone',    a.phone ?? '—'],
      ['Boutiques',    a.shopCount],
      ['Technologie',  TECHNOLOGY_LABELS[a.technology as keyof typeof TECHNOLOGY_LABELS] ?? a.technology],
    ]
    const url = adminUrl(a)
    await sendEmail({
      to:      TEAM_INBOX,
      audience: 'team',
      replyTo: `"${a.contactName.replace(/"/g, '')}" <${a.email}>`,
      subject: `Candidature partenaire : ${a.platformName} (${a.companyName})`,
      text: [...rows.map(([k, v]) => `${k.padEnd(12)}: ${v}`), '', a.message, '', url].join('\n'),
      html: `<p>${rows.map(([k, v]) => `<strong>${k}</strong> : ${escapeHtml(v)}`).join('<br>')}</p>
<p style="white-space:pre-wrap">${escapeHtml(a.message)}</p>
<p><a href="${escapeHtml(url)}">Ouvrir la candidature dans l'admin</a></p>`,
    })
  } catch (err) {
    log.error('partner_application.admin_email_error', { err: err instanceof Error ? err.name : 'unknown' })
  }
}
