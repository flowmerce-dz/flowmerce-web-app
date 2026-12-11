// lib/delivery/parcel-polling.ts — Flowmerce
//
// Suivi des colis par interrogation, pour les transporteurs sans webhook
// (Yalidine) : l'historique de chaque colis non terminé est relu
// (`adapter.fetchParcelHistory`) et ses nouveaux états sont appliqués.
// Serveur uniquement.
//
// Deux déclencheurs :
//   · ouverture d'une réclamation dans le dashboard (`refreshClaimParcels`) :
//     au plus une fois toutes les 5 minutes par réclamation, dans un délai
//     court, et sans jamais lever (l'affichage ne dépend pas du transporteur) ;
//   · une fois par jour (`pollAllParcels`, app/api/cron/delivery-polling) :
//     tous les colis non terminés, au rythme des quotas du transporteur.
//
// Mêmes règles que les webhooks ZR (lib/delivery/zr-express/webhook-handler.ts) :
//   · chaque état est historisé une seule fois (même état, même date : ignoré) ;
//   · l'état courant du colis ne recule jamais : seul un état daté d'après le
//     dernier appliqué le remplace ;
//   · le statut logistique de l'opération est recalculé sous verrou de
//     l'opération (aucune transition perdue ou doublée).
//
// Rien n'est journalisé hormis des identifiants et des codes d'erreur.

import type { DeliveryOperationType, DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { DELIVERY_ADAPTERS } from './adapters'
import { getActiveDeliveryCredentials } from './credentials'
import { deliveryErrorCode } from './errors'
import { markDeliveryIntegrationUnverified } from './integrations'
import { computeLogisticStatus, type LogisticStatus } from './logistic-status'
import { DELIVERY_PROVIDER_KEYS } from './providers'
import type { ParcelHistoryEntry, ParcelPhase } from './types'

/** Un rafraîchissement par réclamation au plus, sur cette durée. */
export const CLAIM_REFRESH_INTERVAL_MS = 5 * 60_000
/** Délai total d'un rafraîchissement à l'ouverture d'une réclamation. */
export const CLAIM_REFRESH_BUDGET_MS = 4_000
/** Rythme du suivi quotidien, tous comptes confondus : 5 requêtes par seconde au plus. */
export const DAILY_GLOBAL_LIMITS: readonly RateLimit[] = [{ count: 5, windowMs: 1_000 }]
/** Et par compte transporteur, sous ses quotas (Yalidine : 5/s, 50/min). */
export const DAILY_ACCOUNT_LIMITS: readonly RateLimit[] = [
  { count: 5,  windowMs: 1_000 },
  { count: 50, windowMs: 60_000 },
]
/** Durée maximale du suivi quotidien (la fonction est coupée à 300 s). */
export const DAILY_BUDGET_MS = 240_000
/** Garde-fou : opérations relues au plus par passage quotidien. */
const MAX_OPERATIONS = 500

/** Fin de parcours : un colis dans cet état n'est plus interrogé. */
const TERMINAL_PHASES: ReadonlySet<ParcelPhase> = new Set(['DELIVERED', 'BACK_TO_VENDOR', 'FAILED'])

export interface LogisticsTransition {
  operationId: string
  type:        DeliveryOperationType
  from:        string | null
  to:          LogisticStatus
}

export interface PollSummary {
  /** Colis dont l'historique a été lu. */
  polled:      number
  /** Nouveaux états enregistrés. */
  newEvents:   number
  /** Colis en erreur chez le transporteur (ou de notre côté). */
  errors:      number
  transitions: LogisticsTransition[]
  /** Pourquoi rien n'a été interrogé. */
  skipped?:    'nothing' | 'rate_limited' | 'error'
}

const emptySummary = (skipped?: PollSummary['skipped']): PollSummary =>
  ({ polled: 0, newEvents: 0, errors: 0, transitions: [], ...(skipped ? { skipped } : {}) })

// ── Rythme ───────────────────────────────────────────────────────────────────

export interface RateLimit {
  count:    number
  windowMs: number
}

export interface Clock {
  now():            number
  sleep(ms: number): Promise<void>
}

const realClock: Clock = {
  now:   () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/**
 * Limiteur à fenêtres glissantes : `wait()` rend la main quand une requête de
 * plus respecte TOUTES les limites (ex. 5 par seconde et 50 par minute).
 */
export function createRateLimiter(limits: readonly RateLimit[], clock: Clock = realClock) {
  const stamps: number[] = []
  const longest = Math.max(0, ...limits.map((l) => l.windowMs))
  return {
    async wait(): Promise<void> {
      for (;;) {
        const t = clock.now()
        while (stamps.length > 0 && stamps[0] <= t - longest) stamps.shift()
        let waitMs = 0
        for (const l of limits) {
          const inWindow = stamps.filter((s) => s > t - l.windowMs)
          if (inWindow.length >= l.count) {
            waitMs = Math.max(waitMs, inWindow[inWindow.length - l.count] + l.windowMs - t)
          }
        }
        if (waitMs <= 0) {
          stamps.push(t)
          return
        }
        await clock.sleep(waitMs)
      }
    },
  }
}

// ── Colis à interroger ───────────────────────────────────────────────────────

interface PollTarget {
  parcelId:         string
  externalParcelId: string
  operationId:      string
  provider:         DeliveryProvider
  vendorId:         string
  updatedAt:        Date
}

/** Transporteurs suivis par interrogation. */
function pollingProviders(): DeliveryProvider[] {
  return DELIVERY_PROVIDER_KEYS.filter((p) => {
    const a = DELIVERY_ADAPTERS[p]
    return a.capabilities.polling && !!a.fetchParcelHistory
  })
}

/**
 * Colis non terminés d'opérations créées chez un transporteur suivi par
 * interrogation (hors étapes manuelles, hors opérations terminées).
 */
async function pollTargets(claimId?: string): Promise<PollTarget[]> {
  const providers = pollingProviders()
  if (providers.length === 0) return []
  const ops = await prisma.deliveryOperation.findMany({
    where: {
      ...(claimId ? { claimId } : {}),
      provider:      { in: providers },
      requestStatus: 'CREATED',
      manualStep:    null,
    },
    select: {
      id: true, provider: true, logisticStatus: true,
      claim:   { select: { vendorId: true } },
      parcels: { select: { id: true, externalParcelId: true, rawStateName: true, updatedAt: true } },
    },
    orderBy: { updatedAt: 'asc' },
    take:    MAX_OPERATIONS,
  })

  const targets: PollTarget[] = []
  for (const op of ops) {
    if (op.logisticStatus === 'COMPLETED') continue
    const adapter = DELIVERY_ADAPTERS[op.provider]
    for (const p of op.parcels) {
      if (TERMINAL_PHASES.has(adapter.parcelPhase(p.rawStateName))) continue
      targets.push({
        parcelId:         p.id,
        externalParcelId: p.externalParcelId,
        operationId:      op.id,
        provider:         op.provider,
        vendorId:         op.claim.vendorId,
        updatedAt:        p.updatedAt,
      })
    }
  }
  return targets
}

// ── Application d'un historique ──────────────────────────────────────────────

const eventKey = (stateName: string | null, at: Date) => `${stateName ?? ''}|${at.getTime()}`

/**
 * Enregistre les états encore inconnus d'un colis, met à jour son état
 * courant s'ils sont plus récents, puis recalcule le statut de l'opération.
 * Atomique. Renvoie la transition du statut logistique, s'il a changé.
 */
export async function applyParcelHistory(
  target:  { parcelId: string; operationId: string },
  entries: readonly ParcelHistoryEntry[],
  now:     Date = new Date(),
): Promise<{ newEvents: number; transition: LogisticsTransition | null }> {
  const sorted = entries
    .filter((e) => e.rawStatus.trim() !== '' && !Number.isNaN(e.occurredAt.getTime()))
    .map((e) => ({ ...e, rawStatus: e.rawStatus.trim() }))
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
  if (sorted.length === 0) return { newEvents: 0, transition: null }

  return prisma.$transaction(async (tx) => {
    // Verrou de l'opération, comme pour un webhook : un seul recalcul à la fois.
    await tx.$queryRaw`SELECT "id" FROM "DeliveryOperation" WHERE "id" = ${target.operationId} FOR UPDATE`

    const known = await tx.deliveryParcelEvent.findMany({
      where:  { parcelId: target.parcelId },
      select: { stateName: true, occurredAt: true },
    })
    const seen  = new Set(known.map((k) => eventKey(k.stateName, k.occurredAt)))
    const fresh = sorted.filter((e) => {
      const k = eventKey(e.rawStatus, e.occurredAt)
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    if (fresh.length === 0) return { newEvents: 0, transition: null }

    await tx.deliveryParcelEvent.createMany({
      data: fresh.map((e) => ({
        parcelId:   target.parcelId,
        eventType:  'status.polled',
        stateName:  e.rawStatus,
        isReturn:   e.isReturn,
        occurredAt: e.occurredAt,
      })),
    })

    // L'état courant ne recule jamais : seul un état plus récent le remplace.
    const current = await tx.deliveryParcel.findUnique({ where: { id: target.parcelId }, select: { lastEventAt: true } })
    const latest  = fresh[fresh.length - 1]
    if (!current?.lastEventAt || latest.occurredAt >= current.lastEventAt) {
      await tx.deliveryParcel.update({
        where: { id: target.parcelId },
        data:  {
          rawStateName: latest.rawStatus,
          ...(latest.isReturn !== null ? { isReturn: latest.isReturn } : {}),
          lastEventAt:  latest.occurredAt,
        },
      })
    }

    const op = await tx.deliveryOperation.findUnique({
      where:  { id: target.operationId },
      select: {
        type: true, provider: true, requestStatus: true, logisticStatus: true,
        parcels: { select: { role: true, rawStateName: true, isReturn: true } },
      },
    })
    if (!op || op.requestStatus !== 'CREATED') return { newEvents: fresh.length, transition: null }
    const next = computeLogisticStatus(op.provider, op.type, op.parcels)
    if (next === op.logisticStatus) return { newEvents: fresh.length, transition: null }
    await tx.deliveryOperation.update({
      where: { id: target.operationId },
      data:  { logisticStatus: next, completedAt: next === 'COMPLETED' ? now : null },
    })
    return {
      newEvents:  fresh.length,
      transition: { operationId: target.operationId, type: op.type, from: op.logisticStatus, to: next },
    }
  })
}

// ── Interrogation ────────────────────────────────────────────────────────────

interface PollOptions {
  signal?:   AbortSignal
  /** Instant (ms) au-delà duquel plus aucun colis n'est interrogé. */
  deadline?: number
  /** Un limiteur par compte transporteur (les quotas sont par compte). */
  limiter?:  () => { wait(): Promise<void> }
  /** Limiteur commun à tous les comptes. */
  globalLimiter?: { wait(): Promise<void> }
  clock?:    Clock
}

/** Interroge les colis, groupés par marchand et transporteur. Ne lève pas. */
async function pollTargetsWith(targets: readonly PollTarget[], options: PollOptions): Promise<PollSummary> {
  const clock   = options.clock ?? realClock
  const summary = emptySummary()
  const groups  = new Map<string, PollTarget[]>()
  for (const t of targets) {
    const k = `${t.vendorId}|${t.provider}`
    groups.set(k, [...(groups.get(k) ?? []), t])
  }
  const outOfTime = () => options.signal?.aborted || (options.deadline !== undefined && clock.now() >= options.deadline)

  for (const group of groups.values()) {
    if (outOfTime()) break
    const { vendorId, provider } = group[0]
    const adapter = DELIVERY_ADAPTERS[provider]
    if (!adapter.fetchParcelHistory) continue

    let creds: Awaited<ReturnType<typeof getActiveDeliveryCredentials>>
    try {
      creds = await getActiveDeliveryCredentials(vendorId, provider)
    } catch {
      summary.errors += group.length
      continue
    }
    if (!creds.ok) continue // intégration déconnectée ou illisible : rien à interroger

    const limiter = options.limiter?.()
    for (const target of group) {
      if (limiter) await limiter.wait()
      if (options.globalLimiter) await options.globalLimiter.wait()
      if (outOfTime()) break
      try {
        const entries = await adapter.fetchParcelHistory(creds.credentials, target.externalParcelId, { signal: options.signal })
        summary.polled++
        const res = await applyParcelHistory(target, entries)
        summary.newEvents += res.newEvents
        if (res.transition) summary.transitions.push(res.transition)
      } catch (err) {
        summary.errors++
        const code = deliveryErrorCode(err)
        log.warn('delivery.poll_failed', { vendorId, provider, operationId: target.operationId, err: code })
        if (code === 'unauthorized') {
          await markDeliveryIntegrationUnverified(vendorId, provider).catch(() => {})
          break
        }
        // Quota atteint : ce compte attendra le prochain passage.
        if (code === 'rate_limited') break
      }
    }
  }
  return summary
}

/**
 * Ouverture d'une réclamation : relit les colis non terminés, au plus une
 * fois toutes les 5 minutes, en `CLAIM_REFRESH_BUDGET_MS` au plus.
 * Ne lève JAMAIS : une erreur du transporteur ou de la base laisse
 * simplement l'affichage tel qu'il était.
 */
export async function refreshClaimParcels(
  claimId: string,
  options: { budgetMs?: number } = {},
): Promise<PollSummary> {
  try {
    const targets = await pollTargets(claimId)
    if (targets.length === 0) return emptySummary('nothing')
    if (!(await checkRateLimit(`delivery-poll:${claimId}`, 1, CLAIM_REFRESH_INTERVAL_MS))) {
      return emptySummary('rate_limited')
    }
    const summary = await pollTargetsWith(targets, {
      signal: AbortSignal.timeout(options.budgetMs ?? CLAIM_REFRESH_BUDGET_MS),
    })
    if (summary.newEvents > 0 || summary.errors > 0) {
      log.info('delivery.claim_polled', { claimId, polled: summary.polled, newEvents: summary.newEvents, errors: summary.errors })
    }
    return summary
  } catch (err) {
    log.warn('delivery.claim_poll_error', { claimId, err: err instanceof Error ? err.name : 'unknown' })
    return emptySummary('error')
  }
}

/**
 * Passage quotidien : tous les colis non terminés, les moins récemment mis à
 * jour d'abord, au rythme `DAILY_GLOBAL_LIMITS` (tous comptes) et
 * `DAILY_ACCOUNT_LIMITS` (par compte), dans `DAILY_BUDGET_MS`. Ne lève pas
 * sur une erreur du transporteur.
 */
export async function pollAllParcels(options: { clock?: Clock; budgetMs?: number } = {}): Promise<PollSummary> {
  const clock   = options.clock ?? realClock
  const targets = (await pollTargets()).sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
  if (targets.length === 0) return emptySummary('nothing')
  const summary = await pollTargetsWith(targets, {
    deadline: clock.now() + (options.budgetMs ?? DAILY_BUDGET_MS),
    limiter:       () => createRateLimiter(DAILY_ACCOUNT_LIMITS, clock),
    globalLimiter: createRateLimiter(DAILY_GLOBAL_LIMITS, clock),
    clock,
  })
  log.info('delivery.daily_poll', {
    targets: targets.length, polled: summary.polled, newEvents: summary.newEvents,
    errors: summary.errors, transitions: summary.transitions.length,
  })
  return summary
}
