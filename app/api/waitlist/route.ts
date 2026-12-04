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
import { EMAIL_BASE_URL, EMAIL_COLORS, renderEmailLayout } from '@/lib/email-layout'
import { log } from '@/lib/logger'
import { WaitlistSchema } from '@/lib/waitlist'
import { getTranslations } from 'next-intl/server'

const TEAM_INBOX = 'contact@flowmerce-dz.com'

// Message affiché au visiteur, dans sa langue, selon le champ refusé par le schéma.
const FIELD_ERRORS = {
  name:     'nameShort',
  shopName: 'shopNameShort',
  phone:    'phoneInvalid',
  email:    'emailInvalid',
} as const

export async function POST(req: NextRequest) {
  const t = await getTranslations('waitlist.errors')
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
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
      { error: fieldError(parsed.error.issues[0]?.path[0], t) },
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
      { error: t('unavailable') },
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
        heading:   'Nouvelle inscription sur la liste d’attente',
        intro:     `<p style="margin:0;"><strong style="color:${EMAIL_COLORS.ink};">${escapeHtml(name)}</strong> souhaite ouvrir un compte marchand pour la boutique <strong style="color:${EMAIL_COLORS.ink};">${escapeHtml(shopName)}</strong>.</p>`,
        details: [
          { label: 'Nom',       value: name },
          { label: 'Boutique',  value: shopName },
          { label: 'Téléphone', value: phone, href: `tel:${phone}` },
          { label: 'Email',     value: email, href: `mailto:${email}` },
        ],
        cta: { label: 'Ouvrir la liste d’attente', url: `${EMAIL_BASE_URL}/admin/waitlist` },
      }),
    }).catch((err) => log.error('waitlist.notify_error', { err: String(err) })),
  )

  return NextResponse.json({ ok: true })
}

function fieldError(
  field: PropertyKey | undefined,
  t: Awaited<ReturnType<typeof getTranslations<'waitlist.errors'>>>,
): string {
  return typeof field === 'string' && field in FIELD_ERRORS
    ? t(FIELD_ERRORS[field as keyof typeof FIELD_ERRORS])
    : t('invalid')
}
