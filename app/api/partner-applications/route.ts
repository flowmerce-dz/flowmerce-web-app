// app/api/partner-applications/route.ts
//
// Formulaire public « Devenir partenaire ». Même protections que /api/contact :
//   1. champ piège `website_confirm` : rempli = robot, réponse 200 sans rien
//      enregistrer ni envoyer ;
//   2. limites APRÈS la validation (une faute de frappe ne consomme pas le
//      quota) : 3 candidatures par heure et par IP, 2 par jour et par e-mail.
// L'adresse IP sert au compteur seulement ; elle n'est pas enregistrée.
//
// Programme partenaires masqué (lib/partner-program.ts) : 404 avant toute
// lecture du corps, sans rien enregistrer, compter ni envoyer.

import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { log } from '@/lib/logger'
import { applicationSchema, createPartnerApplication } from '@/lib/partners/applications'
import { PARTNER_PROGRAM_ENABLED } from '@/lib/partner-program'

const HOUR = 60 * 60 * 1000

const INVALID = 'Formulaire invalide'

export async function POST(req: NextRequest) {
  if (!PARTNER_PROGRAM_ENABLED) {
    return NextResponse.json({ error: 'Introuvable' }, { status: 404 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: INVALID }, { status: 400 })
  }

  const parsed = applicationSchema().safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? INVALID }, { status: 422 })
  }

  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0].trim() ??
    req.headers.get('x-real-ip') ??
    'unknown'

  if (parsed.data.website_confirm && parsed.data.website_confirm.trim() !== '') {
    log.warn('partner_application.honeypot')
    return NextResponse.json({ ok: true })
  }

  const allowed =
    (await checkRateLimit(`partner-apply:ip:${ip}`, 3, HOUR)) &&
    (await checkRateLimit(`partner-apply:email:${parsed.data.email}`, 2, 24 * HOUR))
  if (!allowed) {
    return NextResponse.json({ error: 'Trop de candidatures envoyées. Réessayez plus tard.' }, { status: 429 })
  }

  try {
    await createPartnerApplication(parsed.data)
    return NextResponse.json({ ok: true }, { status: 201 })
  } catch (err) {
    log.error('partner_application.create_error', { err: err instanceof Error ? err.name : 'unknown' })
    return NextResponse.json(
      { error: 'Envoi impossible pour le moment. Réessayez dans quelques minutes.' },
      { status: 503 },
    )
  }
}
