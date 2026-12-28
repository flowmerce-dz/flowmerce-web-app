// app/api/webhooks/zr/[integrationId]/route.ts — Flowmerce
//
// Webhooks ZR Express (Svix) : suivi automatique des opérations logistiques.
// Chaque intégration déclare chez ZR sa propre URL :
// `${PUBLIC_WEBHOOK_BASE_URL}/api/webhooks/zr/<integrationId>`. L'id désigne
// le secret de vérification ; il n'est pas secret, seule la signature Svix
// prouve l'origine de l'appel.
// Toute la logique est dans lib/delivery/zr-express/webhook-handler.ts.
//
// · corps lu BRUT (la signature porte sur l'octet près) ;
// · aucun appel à ZR, réponse rapide ; notifications après la réponse ;
// · le corps n'est jamais journalisé (données client) ;
// · 401 : signature ou intégration invalide ; 413 : corps trop gros ;
//   5xx : erreur de notre côté, Svix réessaiera (l'idempotence sur svix-id
//   n'est acquise qu'avec le traitement, dans la même transaction).

import { NextRequest, NextResponse, after } from 'next/server'
import { log } from '@/lib/logger'
import { handleZrWebhook, MAX_WEBHOOK_BODY } from '@/lib/delivery/zr-express/webhook-handler'
import { notifyOperationCompleted, notifyOperationFailed } from '@/lib/services/logistics-notification'

export const dynamic = 'force-dynamic'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ integrationId: string }> },
) {
  const { integrationId } = await params

  const declared = Number(req.headers.get('content-length') ?? 0)
  if (declared > MAX_WEBHOOK_BODY) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })

  const rawBody = await req.text()
  if (rawBody.length > MAX_WEBHOOK_BODY) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })

  try {
    const res = await handleZrWebhook({ integrationId, headers: req.headers, rawBody })
    if (res.status === 401) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if (res.outcome === 'processed' && res.transition) {
      const t = res.transition
      if (t.to === 'COMPLETED') after(() => notifyOperationCompleted(t.operationId, t.type))
      if (t.to === 'FAILED')    after(() => notifyOperationFailed(t.operationId))
    }
    return NextResponse.json({ received: true })
  } catch (err) {
    log.error('delivery.webhook_error', { err: err instanceof Error ? err.name : 'unknown' })
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
