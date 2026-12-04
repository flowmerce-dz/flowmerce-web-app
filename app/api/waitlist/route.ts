// app/api/waitlist/route.ts
//
// Formulaire public « Rejoindre la liste d'attente ».
//
//   1. Champ piège `fm_hp` rempli → 200 sans rien enregistrer ni envoyer,
//      pour ne pas renseigner le robot sur le filtrage.
//   2. Email déjà inscrit → même réponse que pour une nouvelle inscription :
//      le formulaire ne révèle pas quelles adresses sont sur la liste.
//   3. Nouvelle inscription → notification à l'équipe via after(), après la
//      réponse : un échec SMTP ne fait pas échouer l'inscription.

import { NextRequest, NextResponse, after } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { escapeHtml, sendEmail } from '@/lib/email'
import { renderEmailLayout } from '@/lib/email-layout'
import { env } from '@/lib/env'
import { log } from '@/lib/logger'
import { WaitlistSchema } from '@/lib/waitlist'

const TEAM_INBOX = 'contact@flowmerce-dz.com'

export async function POST(req: NextRequest) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body JSON invalide' }, { status: 400 })
  }

  // Le piège est contrôlé avant la validation : un robot qui remplit tous les
  // champs au hasard reçoit aussi un succès, pas un message d'erreur.
  const trap = (body as { fm_hp?: unknown } | null)?.fm_hp
  if (typeof trap === 'string' && trap.trim() !== '') {
    log.warn('waitlist.honeypot')
    return NextResponse.json({ ok: true })
  }

  const parsed = WaitlistSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Formulaire invalide' },
      { status: 422 },
    )
  }

  const { name, shopName, phone, email } = parsed.data

  try {
    await prisma.waitlistEntry.create({ data: { name, shopName, phone, email } })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return NextResponse.json({ ok: true })
    }
    log.error('waitlist.create_error', { err: String(err) })
    return NextResponse.json(
      { error: 'Inscription impossible pour le moment. Réessayez dans quelques minutes.' },
      { status: 500 },
    )
  }

  after(() =>
    sendEmail({
      to:      TEAM_INBOX,
      subject: "Nouvelle inscription — liste d'attente",
      text: [
        `Nom      : ${name}`,
        `Boutique : ${shopName}`,
        `Téléphone: ${phone}`,
        `Email    : ${email}`,
      ].join('\n'),
      html: renderEmailLayout({
        title:     "Nouvelle inscription — liste d'attente",
        preheader: `${name} (${shopName}) souhaite rejoindre Flowmerce.`,
        eyebrow:   'Liste d’attente',
        heading:   'Nouvelle inscription',
        intro:     `<p style="margin:0;"><strong style="color:#0f1a3d;">${escapeHtml(name)}</strong> souhaite ouvrir un compte marchand pour la boutique <strong style="color:#0f1a3d;">${escapeHtml(shopName)}</strong>.</p>`,
        details: [
          { label: 'Nom',       value: name },
          { label: 'Boutique',  value: shopName },
          { label: 'Téléphone', value: phone, href: `tel:${phone}` },
          { label: 'Email',     value: email, href: `mailto:${email}` },
        ],
        cta: { label: 'Ouvrir la liste d’attente', url: `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')}/admin/waitlist` },
      }),
    }).catch((err) => log.error('waitlist.notify_error', { err: String(err) })),
  )

  return NextResponse.json({ ok: true })
}
