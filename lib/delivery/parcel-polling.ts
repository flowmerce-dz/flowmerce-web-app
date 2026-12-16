// lib/delivery/parcel-polling.ts — Flowmerce
//
// Suivi des colis par interrogation, pour les transporteurs sans webhook
// (Yalidine, Guepex) : l'historique de chaque colis non terminé est relu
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
//   · un événement marqué `keepState` (inconnu ou ambigu, ex. NOEST) est
//     historisé mais ne devient jamais l'état courant ;
//   · le statut logistique de l'opération est recalculé sous verrou de
//     l'opération (aucune transition perdue ou doublée).
//
// Transporteur qui lit plusieurs colis en un appel (`fetchParcelHistories`,
// ex. Ecotrack : get/trackings/info par lots de 100) : un appel par lot de
// `historyBatchSize` colis du même compte, au lieu d'un appel par colis.
//
// Opération avec colis ET étape manuelle après eux (`parcelManualSteps`) :
// ses colis sont suivis, mais elle n'est jamais terminée ici — seulement à la
// confirmation du marchand (lib/delivery/operations.ts, `confirmManualStep`).
//
// Échange dont le colis retour n'a pas été trouvé à la création
// (`exchangeReturnOptional`) : il est recherché à nouveau à chaque passage
// (`adapter.findExchangeReturnParcel`, même règle qu'à la création), rattaché
// à l'opération s'il est trouvé, puis suivi comme les autres colis.
//
// Rien n'est journalisé hormis des identifiants et des codes d'erreur.

import type { DeliveryOperationType, DeliveryParcelRole, DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import { DELIVERY_ADAPTERS } from './adapters'
import { getActiveDeliveryCredentials } from './credentials'
import { deliveryErrorCode } from './errors'
import { markDeliveryIntegrationUnverified } from './integrations'
import { computeLogisticStatus, withManualStep, type LogisticStatus } from './logistic-status'
import { DELIVERY_PROVIDER_KEYS } from './providers'
import type { CreatedParcel, ParcelHistoryEntry, ParcelPhase } from './types'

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
  /** Colis retour d'échange retrouvés et rattachés. */
  returnParcelsFound: number
  /** Colis en erreur chez le transporteur (ou de notre côté). */
  errors:      number
  transitions: LogisticsTransition[]
  /** Pourquoi rien n'a été interrogé. */
  skipped?:    'nothing' | 'rate_limited' | 'error'
}

const emptySummary = (skipped?: PollSummary['skipped']): PollSummary =>
  ({ polled: 0, newEvents: 0, returnParcelsFound: 0, errors: 0, transitions: [], ...(skipped ? { skipped } : {}) })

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
    return a.capabilities.polling && (!!a.fetchParcelHistory || !!a.fetchParcelHistories)
  })
}

/** Échange suivi sans colis retour : colis retour à rechercher à partir du colis principal. */
interface ReturnSearchTarget {
  operationId:  string
  provider:     DeliveryProvider
  vendorId:     string
  mainParcelId: string
}

interface Targets {
  parcels:        PollTarget[]
  returnSearches: ReturnSearchTarget[]
}

/** Statuts logistiques terminaux : ces opérations ne sont plus interrogées. */
const TERMINAL_LOGISTIC_STATUSES = ['COMPLETED', 'FAILED']
/** Opérations lues par lot en base. */
const SCAN_BATCH = 500
/**
 * Garde-fou : opérations parcourues au plus par passage (lectures en base
 * seulement). Au-delà, un avertissement est journalisé.
 */
const MAX_SCANNED = 20_000

/**
 * Colis non terminés d'opérations créées chez un transporteur suivi par
 * interrogation (opérations avec au moins un colis : les étapes manuelles
 * seules n'en ont pas ; hors opérations terminées), et échanges dont le colis
 * retour reste à trouver.
 *
 * Les opérations sont parcourues par lots : une opération dont tous les colis
 * sont terminés mais qui reste « en cours » (étape manuelle pas encore
 * confirmée par le marchand) n'a rien à interroger et ne compte pas dans
 * `MAX_OPERATIONS`. Sans ce parcours, 500 opérations de ce genre, jamais
 * remises à jour donc toujours en tête du tri, bloqueraient le suivi de
 * toutes les autres.
 */
async function pollTargets(claimId?: string): Promise<Targets> {
  const providers = pollingProviders()
  const targets: Targets = { parcels: [], returnSearches: [] }
  if (providers.length === 0) return targets

  const seen = new Set<string>()
  let kept = 0
  for (let skip = 0; kept < MAX_OPERATIONS; skip += SCAN_BATCH) {
    if (skip >= MAX_SCANNED) {
      log.warn('delivery.poll_scan_limit', { scanned: skip, kept })
      break
    }
    const ops = await prisma.deliveryOperation.findMany({
      where: {
        ...(claimId ? { claimId } : {}),
        provider:       { in: providers },
        requestStatus:  'CREATED',
        logisticStatus: { notIn: TERMINAL_LOGISTIC_STATUSES },
        parcels:        { some: {} },
      },
      select: {
        id: true, provider: true, type: true, logisticStatus: true,
        claim:   { select: { vendorId: true } },
        parcels: { select: { id: true, role: true, externalParcelId: true, rawStateName: true, updatedAt: true } },
      },
      // `id` départage les égalités : l'ordre reste stable d'un lot à l'autre.
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      skip,
      take:    SCAN_BATCH,
    })

    for (const op of ops) {
      if (kept >= MAX_OPERATIONS) break
      // Une opération mise à jour pendant le parcours peut changer de lot.
      if (seen.has(op.id)) continue
      seen.add(op.id)
      const before = targets.parcels.length + targets.returnSearches.length
      collectTargets(op, targets)
      if (targets.parcels.length + targets.returnSearches.length > before) kept++
    }
    if (ops.length < SCAN_BATCH) break
  }
  return targets
}

interface PolledOperation {
  id:             string
  provider:       DeliveryProvider
  type:           DeliveryOperationType
  logisticStatus: string | null
  claim:          { vendorId: string }
  parcels:        { id: string; role: DeliveryParcelRole; externalParcelId: string; rawStateName: string | null; updatedAt: Date }[]
}

/** Colis à interroger d'une opération, et recherche du colis retour d'un échange. */
function collectTargets(op: PolledOperation, targets: Targets): void {
  const adapter = DELIVERY_ADAPTERS[op.provider]
  for (const p of op.parcels) {
    if (TERMINAL_PHASES.has(adapter.parcelPhase(p.rawStateName, p.role))) continue
    targets.parcels.push({
      parcelId:         p.id,
      externalParcelId: p.externalParcelId,
      operationId:      op.id,
      provider:         op.provider,
      vendorId:         op.claim.vendorId,
      updatedAt:        p.updatedAt,
    })
  }
  const main = op.parcels.find((p) => p.role === 'NEW')
  // Colis principal terminé (livré, revenu, échec) : plus rien à attendre du retour.
  if (op.type === 'EXCHANGE' && op.logisticStatus !== 'FAILED' && main
      && !TERMINAL_PHASES.has(adapter.parcelPhase(main.rawStateName, main.role))
      && adapter.exchangeReturnOptional && adapter.findExchangeReturnParcel
      && !op.parcels.some((p) => p.role === 'RETURN')) {
    targets.returnSearches.push({
      operationId:  op.id,
      provider:     op.provider,
      vendorId:     op.claim.vendorId,
      mainParcelId: main.externalParcelId,
    })
  }
}

const isUniqueViolation = (err: unknown) =>
  !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002'

/**
 * Rattache le colis retour retrouvé à son échange, sous verrou de l'opération,
 * s'il lui manque toujours, puis recalcule le statut logistique. `null` : déjà
 * rattaché entre-temps, ou ce colis est déjà connu (autre opération).
 */
async function attachReturnParcel(
  target: ReturnSearchTarget,
  parcel: CreatedParcel,
  now:    Date = new Date(),
): Promise<{ parcelId: string; transition: LogisticsTransition | null } | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "DeliveryOperation" WHERE "id" = ${target.operationId} FOR UPDATE`
      const op = await tx.deliveryOperation.findUnique({
        where:  { id: target.operationId },
        select: {
          type: true, provider: true, requestStatus: true, logisticStatus: true,
          manualStep: true, manualConfirmedAt: true,
          parcels: { select: { role: true, rawStateName: true, isReturn: true } },
          claim:   { select: { vendorId: true } },
        },
      })
      if (!op || op.requestStatus !== 'CREATED' || op.parcels.some((p) => p.role === 'RETURN')) return null

      // Colis déjà suivi par une autre opération de ce marchand chez ce
      // transporteur : jamais rattaché deux fois. (L'identifiant n'est unique
      // que par opération en base, pas entre marchands ni transporteurs.)
      const taken = await tx.deliveryParcel.findFirst({
        where:  { externalParcelId: parcel.externalParcelId, operation: { provider: op.provider, claim: { vendorId: op.claim.vendorId } } },
        select: { id: true },
      })
      if (taken) return null

      const created = await tx.deliveryParcel.create({
        data:   { operationId: target.operationId, role: 'RETURN', externalParcelId: parcel.externalParcelId, trackingNumber: parcel.trackingNumber },
        select: { id: true },
      })
      const parcels = [...op.parcels, { role: 'RETURN' as const, rawStateName: null, isReturn: false }]
      const next    = withManualStep(computeLogisticStatus(op.provider, op.type, parcels), op.manualStep, op.manualConfirmedAt)
      if (next === op.logisticStatus) return { parcelId: created.id, transition: null }
      await tx.deliveryOperation.update({
        where: { id: target.operationId },
        data:  { logisticStatus: next, completedAt: next === 'COMPLETED' ? now : null },
      })
      return { parcelId: created.id, transition: { operationId: target.operationId, type: op.type, from: op.logisticStatus, to: next } }
    })
  } catch (err) {
    if (isUniqueViolation(err)) return null
    throw err
  }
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
    // Événements `keepState` : historisés seulement, l'état ne change pas.
    const stateful = fresh.filter((e) => !e.keepState)
    const latest   = stateful[stateful.length - 1]
    const current  = latest
      ? await tx.deliveryParcel.findUnique({ where: { id: target.parcelId }, select: { lastEventAt: true } })
      : null
    if (latest && (!current?.lastEventAt || latest.occurredAt >= current.lastEventAt)) {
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
        manualStep: true, manualConfirmedAt: true,
        parcels: { select: { role: true, rawStateName: true, isReturn: true } },
      },
    })
    if (!op || op.requestStatus !== 'CREATED') return { newEvents: fresh.length, transition: null }
    // Étape manuelle après les colis : terminée par le marchand seulement.
    const next = withManualStep(computeLogisticStatus(op.provider, op.type, op.parcels), op.manualStep, op.manualConfirmedAt)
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

/**
 * Erreur du transporteur sur un compte : `true` si ce compte doit s'arrêter
 * là (identifiants refusés → intégration « à reconnecter », ou quota atteint :
 * ce compte attendra le prochain passage).
 */
async function stopAccountOn(err: unknown, ctx: { vendorId: string; provider: DeliveryProvider; operationId: string; step: 'history' | 'return_search' }): Promise<boolean> {
  const code = deliveryErrorCode(err)
  log.warn('delivery.poll_failed', { vendorId: ctx.vendorId, provider: ctx.provider, operationId: ctx.operationId, step: ctx.step, err: code })
  if (code === 'unauthorized') {
    await markDeliveryIntegrationUnverified(ctx.vendorId, ctx.provider).catch(() => {})
    return true
  }
  return code === 'rate_limited'
}

/** Interroge les colis, groupés par marchand et transporteur. Ne lève pas. */
async function pollTargetsWith(targets: Targets, options: PollOptions): Promise<PollSummary> {
  const clock   = options.clock ?? realClock
  const summary = emptySummary()
  const groups  = new Map<string, Targets>()
  const groupOf = (vendorId: string, provider: DeliveryProvider) => {
    const k = `${vendorId}|${provider}`
    let g = groups.get(k)
    if (!g) groups.set(k, g = { parcels: [], returnSearches: [] })
    return g
  }
  for (const t of targets.returnSearches) groupOf(t.vendorId, t.provider).returnSearches.push(t)
  for (const t of targets.parcels) groupOf(t.vendorId, t.provider).parcels.push(t)
  const outOfTime = () => options.signal?.aborted || (options.deadline !== undefined && clock.now() >= options.deadline)

  for (const group of groups.values()) {
    if (outOfTime()) break
    const { vendorId, provider } = group.returnSearches[0] ?? group.parcels[0]
    const adapter = DELIVERY_ADAPTERS[provider]
    if (!adapter.fetchParcelHistory && !adapter.fetchParcelHistories) continue

    let creds: Awaited<ReturnType<typeof getActiveDeliveryCredentials>>
    try {
      creds = await getActiveDeliveryCredentials(vendorId, provider)
    } catch {
      summary.errors += group.parcels.length + group.returnSearches.length
      continue
    }
    if (!creds.ok) continue // intégration déconnectée ou illisible : rien à interroger

    const limiter = options.limiter?.()
    const pace = async () => {
      if (limiter) await limiter.wait()
      if (options.globalLimiter) await options.globalLimiter.wait()
    }
    let stopped = false

    // 1. Colis retour d'échange encore inconnus : un colis retrouvé est suivi
    //    dès ce passage (ajouté aux colis à interroger).
    for (const target of group.returnSearches) {
      if (!adapter.findExchangeReturnParcel) break
      // Deux requêtes chez Yalidine (colis principal, puis colis annexes).
      await pace(); await pace()
      if (outOfTime()) break
      try {
        const found = await adapter.findExchangeReturnParcel(creds.credentials, target.mainParcelId, { signal: options.signal })
        if (!found) continue
        const attached = await attachReturnParcel(target, found)
        if (!attached) continue
        summary.returnParcelsFound++
        if (attached.transition) summary.transitions.push(attached.transition)
        log.info('delivery.return_parcel_found', { vendorId, provider, operationId: target.operationId })
        group.parcels.push({
          parcelId:         attached.parcelId,
          externalParcelId: found.externalParcelId,
          operationId:      target.operationId,
          provider,
          vendorId,
          updatedAt:        new Date(),
        })
      } catch (err) {
        summary.errors++
        if (await stopAccountOn(err, { vendorId, provider, operationId: target.operationId, step: 'return_search' })) {
          stopped = true
          break
        }
      }
    }
    if (stopped) continue

    // 2. Historique des colis non terminés : par lots (un appel par lot) si
    //    le transporteur le permet, sinon colis par colis.
    if (adapter.fetchParcelHistories) {
      const size = Math.max(1, adapter.historyBatchSize ?? 1)
      for (let i = 0; i < group.parcels.length; i += size) {
        const batch = group.parcels.slice(i, i + size)
        await pace()
        if (outOfTime()) break
        let histories: Map<string, ParcelHistoryEntry[]>
        try {
          histories = await adapter.fetchParcelHistories(
            creds.credentials, batch.map((t) => t.externalParcelId), { signal: options.signal },
          )
        } catch (err) {
          summary.errors += batch.length
          if (await stopAccountOn(err, { vendorId, provider, operationId: batch[0].operationId, step: 'history' })) break
          continue
        }
        for (const target of batch) {
          const entries = histories.get(target.externalParcelId)
          // Absent de la réponse : rien à appliquer, le colis sera relu au prochain passage.
          if (!entries) continue
          summary.polled++
          try {
            const res = await applyParcelHistory(target, entries)
            summary.newEvents += res.newEvents
            if (res.transition) summary.transitions.push(res.transition)
          } catch (err) {
            summary.errors++
            log.warn('delivery.poll_failed', { vendorId, provider, operationId: target.operationId, step: 'apply', err: deliveryErrorCode(err) })
          }
        }
      }
      continue
    }
    const fetchHistory = adapter.fetchParcelHistory
    if (!fetchHistory) continue
    for (const target of group.parcels) {
      await pace()
      if (outOfTime()) break
      try {
        const entries = await fetchHistory(creds.credentials, target.externalParcelId, { signal: options.signal })
        summary.polled++
        const res = await applyParcelHistory(target, entries)
        summary.newEvents += res.newEvents
        if (res.transition) summary.transitions.push(res.transition)
      } catch (err) {
        summary.errors++
        if (await stopAccountOn(err, { vendorId, provider, operationId: target.operationId, step: 'history' })) break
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
    if (targets.parcels.length === 0 && targets.returnSearches.length === 0) return emptySummary('nothing')
    if (!(await checkRateLimit(`delivery-poll:${claimId}`, 1, CLAIM_REFRESH_INTERVAL_MS))) {
      return emptySummary('rate_limited')
    }
    const summary = await pollTargetsWith(targets, {
      signal: AbortSignal.timeout(options.budgetMs ?? CLAIM_REFRESH_BUDGET_MS),
    })
    if (summary.newEvents > 0 || summary.errors > 0 || summary.returnParcelsFound > 0) {
      log.info('delivery.claim_polled', {
        claimId, polled: summary.polled, newEvents: summary.newEvents,
        returnParcelsFound: summary.returnParcelsFound, errors: summary.errors,
      })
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
  const targets = await pollTargets()
  targets.parcels.sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
  if (targets.parcels.length === 0 && targets.returnSearches.length === 0) return emptySummary('nothing')
  const summary = await pollTargetsWith(targets, {
    deadline: clock.now() + (options.budgetMs ?? DAILY_BUDGET_MS),
    limiter:       () => createRateLimiter(DAILY_ACCOUNT_LIMITS, clock),
    globalLimiter: createRateLimiter(DAILY_GLOBAL_LIMITS, clock),
    clock,
  })
  log.info('delivery.daily_poll', {
    targets: targets.parcels.length, returnSearches: targets.returnSearches.length,
    polled: summary.polled, newEvents: summary.newEvents, returnParcelsFound: summary.returnParcelsFound,
    errors: summary.errors, transitions: summary.transitions.length,
  })
  return summary
}
