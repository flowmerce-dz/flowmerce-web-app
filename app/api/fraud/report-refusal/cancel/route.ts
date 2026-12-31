// POST /api/fraud/report-refusal/cancel
//
// Annule le signalement d'un refus de livraison fait par erreur (mauvaise
// commande, client finalement livré) : la commande n'est plus signalée et le
// refus ne compte plus nulle part. Un signalement partagé touche le score du
// client chez d'autres marchands : une erreur doit pouvoir être corrigée par
// celui qui l'a faite. C'est aussi le moyen de changer son motif ou son accord.
//
// Un vendeur n'annule que ses propres signalements. Rien à annuler : 200 et
// `cancelled: false`, un rejeu est sans effet. Signaler de nouveau la commande
// consomme le quota comme un premier signalement (../route.ts) : alterner
// signalement et annulation reste donc borné.
//
// Auth : x-api-key du vendeur (ou Authorization: Bearer)
// Body : { order_id }

import { NextRequest, NextResponse } from 'next/server'
import { validateApiKey } from '@/lib/api-key-auth'
import { cancelRefusal }  from '@/lib/fraud-score'
import { log }            from '@/lib/logger'

export async function POST(req: NextRequest) {
  const rawKey =
    req.headers.get('x-api-key') ||
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    null

  const auth = await validateApiKey(rawKey)
  if (!auth.ok) return auth.response
  const { vendorId } = auth.keyRecord

  let body: Record<string, unknown> | null
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body JSON invalide' }, { status: 400 })
  }

  const orderId = body?.order_id ? String(body.order_id).trim() : ''
  if (!orderId) {
    return NextResponse.json({ error: 'order_id requis' }, { status: 422 })
  }

  const cancelled = await cancelRefusal(vendorId, orderId)
  if (cancelled) log.info('report-refusal.cancelled', { vendorId, orderId })

  return NextResponse.json({ ok: true, cancelled })
}
