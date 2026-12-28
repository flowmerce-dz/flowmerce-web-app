// lib/delivery/zr-express/webhook-handler.ts — Flowmerce
//
// Traitement d'un webhook ZR Express (Svix), appelé par
// app/api/webhooks/zr/[integrationId]/route.ts avec le corps BRUT et
// l'identifiant lu dans l'URL. Serveur uniquement.
//
//   1. intégration désignée par l'URL (`/api/webhooks/zr/<integrationId>`,
//      déclarée par Flowmerce chez ZR), active et avec un secret.
//      L'en-tête X-Flowmerce-Integration, que Flowmerce fait aussi poser par
//      ZR, n'est qu'un contrôle de cohérence : présent et différent de l'id
//      de l'URL → 401. Absent → rien ne change.
//      L'id n'est PAS un secret (il figure dans l'URL, connue de ZR et des
//      journaux d'accès) : il ne sert qu'à choisir le secret de vérification ;
//   2. signature Svix vérifiée avec le secret de CETTE intégration : c'est la
//      seule preuve d'authenticité ; invalide → 401 ;
//   3. événement lu (seuls parcel.state.updated et parcel.isReturn.updated
//      sont traités ; le reste est accusé 200 et ignoré) ;
//   4. colis inconnu de Flowmerce, ou rattaché à un autre marchand : 200, et
//      AUCUNE écriture (ZR envoie les événements de tous les colis du
//      marchand, pas seulement ceux créés par Flowmerce) ;
//   5. colis connu, dans une seule transaction : `svix-id` inscrit sous
//      contrainte d'unicité (rejoué → 200 sans effet), événement historisé,
//      état brut / isReturn / lastEventAt mis à jour s'il est plus récent que
//      le dernier appliqué, statut logistique recalculé sous verrou de ligne.
//
// Aucun appel au transporteur ici. Le corps n'est JAMAIS journalisé : il
// contient des données client. Les notifications partent après la réponse.

import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { computeLogisticStatus, type LogisticStatus } from '@/lib/delivery/logistic-status'
import { verifySvixSignature } from '@/lib/delivery/svix'
import { readWebhookSecret } from '@/lib/delivery/tracking-webhooks'
import { ZR_WEBHOOK_EVENT_TYPES } from './client'
import { parseZrDate } from './dates'
import type { DeliveryOperationType } from '@prisma/client'

export const INTEGRATION_HEADER = 'x-flowmerce-integration'
export const MAX_WEBHOOK_BODY   = 256 * 1024

const INTEGRATION_ID_RE = /^[A-Za-z0-9_-]{10,64}$/

const EventSchema = z.object({
  eventType:  z.string(),
  occurredAt: z.string().nullish(),
  data: z.object({
    id:                z.string().min(1).max(128),
    isReturn:          z.boolean().nullish(),
    lastStateUpdateAt: z.string().nullish(),
    state: z.object({ name: z.string().max(128).nullish() }).nullish(),
  }),
})

export interface LogisticsTransition {
  operationId: string
  type:        DeliveryOperationType
  from:        string | null
  to:          LogisticStatus
}

export type WebhookOutcome =
  | { status: 401; outcome: 'unauthorized' }
  | { status: 200; outcome: 'ignored' | 'unknown_parcel' | 'duplicate' }
  | { status: 200; outcome: 'processed'; transition: LogisticsTransition | null }

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002'
}

/** Date de l'événement : celle de l'état, sinon celle de l'événement, sinon maintenant. */
function eventDate(e: z.infer<typeof EventSchema>, now: Date): Date {
  return parseZrDate(e.data.lastStateUpdateAt) ?? parseZrDate(e.occurredAt) ?? now
}

export async function handleZrWebhook(input: {
  /** Identifiant d'intégration lu dans l'URL : désigne le secret, ne prouve rien. */
  integrationId: string
  headers: Headers
  rawBody: string
  now?:    Date
}): Promise<WebhookOutcome> {
  const now = input.now ?? new Date()
  const h   = input.headers

  // 1. Intégration : l'URL la désigne ; l'en-tête, s'il est là, doit concorder.
  const integrationId = input.integrationId
  if (!INTEGRATION_ID_RE.test(integrationId)) {
    log.warn('delivery.webhook_rejected', { reason: 'integration_id' })
    return { status: 401, outcome: 'unauthorized' }
  }
  const declared = h.get(INTEGRATION_HEADER)
  if (declared !== null && declared.trim() !== integrationId) {
    log.warn('delivery.webhook_rejected', { reason: 'integration_mismatch' })
    return { status: 401, outcome: 'unauthorized' }
  }
  const integration = await prisma.deliveryIntegration.findUnique({
    where:  { id: integrationId },
    select: { id: true, vendorId: true, provider: true, isActive: true, webhookSecret: true },
  })
  if (!integration || !integration.isActive || integration.provider !== 'ZR_EXPRESS') {
    log.warn('delivery.webhook_rejected', { reason: 'integration_unknown' })
    return { status: 401, outcome: 'unauthorized' }
  }
  const secret = readWebhookSecret(integration)
  if (!secret) {
    log.warn('delivery.webhook_rejected', { reason: 'no_secret', vendorId: integration.vendorId })
    return { status: 401, outcome: 'unauthorized' }
  }

  // 2. Signature.
  const svixId = h.get('svix-id')
  const verified = verifySvixSignature(
    secret,
    { id: svixId, timestamp: h.get('svix-timestamp'), signature: h.get('svix-signature') },
    input.rawBody,
    now,
  )
  if (!verified.ok || !svixId) {
    log.warn('delivery.webhook_rejected', { reason: verified.ok ? 'missing_headers' : verified.reason, vendorId: integration.vendorId })
    return { status: 401, outcome: 'unauthorized' }
  }

  // 3. Événement.
  let event: z.infer<typeof EventSchema>
  try {
    const parsed = EventSchema.safeParse(JSON.parse(input.rawBody))
    if (!parsed.success) throw new Error('shape')
    event = parsed.data
  } catch {
    log.warn('delivery.webhook_ignored', { reason: 'unreadable', svixId, vendorId: integration.vendorId })
    return { status: 200, outcome: 'ignored' }
  }
  if (!(ZR_WEBHOOK_EVENT_TYPES as readonly string[]).includes(event.eventType)) {
    return { status: 200, outcome: 'ignored' }
  }

  // 4. Colis connu de Flowmerce, d'une opération ZR de CE marchand. L'identifiant
  // ZR n'est unique que par opération : la recherche est bornée au marchand.
  const parcel = await prisma.deliveryParcel.findFirst({
    where: {
      externalParcelId: event.data.id,
      operation:        { provider: 'ZR_EXPRESS', claim: { vendorId: integration.vendorId } },
    },
    orderBy: { createdAt: 'desc' },
    select:  { id: true, operationId: true },
  })
  if (!parcel) {
    return { status: 200, outcome: 'unknown_parcel' }
  }

  // 5. Application, idempotente et atomique.
  const occurredAt = eventDate(event, now)
  const stateName  = event.data.state?.name?.trim() || null
  const isReturn   = typeof event.data.isReturn === 'boolean' ? event.data.isReturn : null

  let transition: LogisticsTransition | null
  try {
    transition = await prisma.$transaction(async (tx) => {
      await tx.webhookEvent.create({ data: { svixId, integrationId: integration.id } })

      // Verrou de l'opération : deux événements de ses colis ne recalculent
      // jamais son statut en même temps (aucune transition perdue ou doublée).
      await tx.$queryRaw`SELECT "id" FROM "DeliveryOperation" WHERE "id" = ${parcel.operationId} FOR UPDATE`

      const current = await tx.deliveryParcel.findUnique({
        where:  { id: parcel.id },
        select: { lastEventAt: true },
      })
      await tx.deliveryParcelEvent.create({
        data: { parcelId: parcel.id, eventType: event.eventType, stateName, isReturn, occurredAt },
      })
      // Svix ne garantit pas l'ordre : un événement plus ancien que le dernier
      // appliqué est historisé, mais ne remplace pas l'état courant.
      if (!current?.lastEventAt || occurredAt >= current.lastEventAt) {
        await tx.deliveryParcel.update({
          where: { id: parcel.id },
          data:  {
            ...(stateName !== null ? { rawStateName: stateName } : {}),
            ...(isReturn !== null ? { isReturn } : {}),
            lastEventAt: occurredAt,
          },
        })
      }

      const op = await tx.deliveryOperation.findUnique({
        where:  { id: parcel.operationId },
        select: {
          type: true, provider: true, requestStatus: true, logisticStatus: true,
          parcels: { select: { role: true, rawStateName: true, isReturn: true } },
        },
      })
      if (!op || op.requestStatus !== 'CREATED') return null
      const next = computeLogisticStatus(op.provider, op.type, op.parcels)
      if (next === op.logisticStatus) return null
      await tx.deliveryOperation.update({
        where: { id: parcel.operationId },
        data:  { logisticStatus: next, completedAt: next === 'COMPLETED' ? now : null },
      })
      return { operationId: parcel.operationId, type: op.type, from: op.logisticStatus, to: next }
    })
  } catch (err) {
    if (isUniqueViolation(err)) {
      log.info('delivery.webhook_duplicate', { svixId, vendorId: integration.vendorId })
      return { status: 200, outcome: 'duplicate' }
    }
    throw err
  }

  log.info('delivery.webhook_processed', {
    svixId,
    vendorId:  integration.vendorId,
    eventType: event.eventType,
    state:     stateName,
    ...(transition ? { operationId: transition.operationId, logisticStatus: transition.to } : {}),
  })
  return { status: 200, outcome: 'processed', transition }
}
