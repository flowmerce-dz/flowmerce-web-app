// app/api/contact/route.ts
//
// Formulaire de contact public.
//
// Destination : contact@flowmerce-dz.com, via le transport partagé de
// `lib/email.ts`. Le `replyTo` porte l'adresse du visiteur pour qu'une
// réponse parte directement vers lui.
//
// Rien n'est persisté : pas de modèle ContactMessage, donc pas de migration.
// Si un jour l'historique des demandes est nécessaire, c'est ici qu'il faudra
// ajouter l'écriture en base avant l'envoi.
//
// Protections :
//   1. Champ piège `website` : rempli = bot, on répond 200 sans envoyer,
//      pour ne pas renseigner le robot sur le filtrage.
//   2. Limite de débit par IP (3 messages par heure) via le même compteur
//      que le formulaire de retour public.
//
// L'ordre compte : la limite est vérifiée APRÈS la validation et le piège.
// Placée avant, trois fautes de frappe suffisaient à bloquer un visiteur
// légitime pendant une heure sans qu'aucun message ne soit parti. Seuls les
// messages réellement envoyables consomment le quota, ce qui protège la
// ressource coûteuse (l'envoi) sans punir l'erreur de saisie.

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkRateLimit } from '@/lib/rate-limit'
import { escapeHtml, sendEmail } from '@/lib/email'
import { EMAIL_COLORS, renderEmailLayout } from '@/lib/email-layout'
import { log } from '@/lib/logger'
import { getTranslations } from 'next-intl/server'

const CONTACT_INBOX = 'contact@flowmerce-dz.com'

type ContactT = Awaited<ReturnType<typeof getTranslations<'contact.errors'>>>

// Messages dans la langue du visiteur : le schéma est construit par requête.
const contactSchema = (t: ContactT) => z.object({
  name:    z.string().trim().min(2, t('nameShort')).max(120),
  email:   z.string().trim().email(t('emailInvalid')).max(200),
  shop:    z.string().trim().max(200).optional().or(z.literal('')),
  message: z.string().trim().min(20, t('messageShort')).max(4000),
  website: z.string().optional(), // piège à bots, doit rester vide
})

export async function POST(req: NextRequest) {
  const t = await getTranslations('contact.errors')
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
  }

  const parsed = contactSchema(t).safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? t('invalid') },
      { status: 422 },
    )
  }

  const { name, email, shop, message, website } = parsed.data

  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0].trim() ??
    req.headers.get('x-real-ip') ??
    'unknown'

  // Bot détecté : on simule le succès sans rien envoyer.
  if (website && website.trim() !== '') {
    log.warn('contact.honeypot', { ip })
    return NextResponse.json({ ok: true })
  }

  const allowed = await checkRateLimit(`contact:${ip}`, 3, 60 * 60 * 1000)
  if (!allowed) {
    return NextResponse.json(
      { error: t('rateLimited') },
      { status: 429 },
    )
  }

  // Heure d'Alger : l'équipe lit l'email en Algérie, quel que soit le fuseau
  // du serveur qui l'envoie.
  const receivedAt = new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone:  'Africa/Algiers',
  }).format(new Date())

  // Aperçu de boîte de réception : le début du message, sur une ligne.
  const preview = message.replace(/\s+/g, ' ')
  const preheader = preview.length > 110 ? `${preview.slice(0, 107)}…` : preview

  const strong = (v: string) =>
    `<strong style="color:${EMAIL_COLORS.ink};">${escapeHtml(v)}</strong>`

  const replyUrl =
    `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent('Re : votre message à Flowmerce')}`

  try {
    await sendEmail({
      to:      CONTACT_INBOX,
      replyTo: email,
      subject: `Contact site : ${name}${shop ? ` (${shop})` : ''}`,
      text: [
        `Nouveau message de ${name}, reçu le ${receivedAt}.`,
        '',
        message,
        '',
        `Nom      : ${name}`,
        `Email    : ${email}`,
        `Boutique : ${shop || 'non renseignée'}`,
        '',
        `Répondez à cet email : la réponse part vers ${email}.`,
      ].join('\n'),
      html: renderEmailLayout({
        title:     `Nouveau message de ${name}`,
        preheader,
        heading:   `Nouveau message de ${name}`,
        intro:     `<p style="margin:0;">${strong(name)} vous écrit depuis le formulaire de contact du site${
          shop ? `, pour la boutique ${strong(shop)}` : ''
        }.</p>`,
        message: { from: name, text: message },
        details: [
          { label: 'Nom',      value: name },
          { label: 'Email',    value: email, href: `mailto:${email}` },
          { label: 'Boutique', value: shop || 'Non renseignée' },
          { label: 'Reçu le',  value: receivedAt },
        ],
        cta:      { label: `Répondre à ${name}`, url: replyUrl },
        footnote: `Vous pouvez aussi répondre directement à cet email&nbsp;: la réponse part vers ${escapeHtml(email)}.`,
      }),
    })

    log.info('contact.sent', { email, shop: shop || null })
    return NextResponse.json({ ok: true })
  } catch (err) {
    log.error('contact.email_error', { err: String(err) })
    return NextResponse.json(
      { error: t('unavailable') },
      { status: 502 },
    )
  }
}
