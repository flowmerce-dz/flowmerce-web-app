// lib/delivery/ecotrack/rate-limit.ts — Flowmerce
//
// Quotas Ecotrack (docs/livraison/ecotrack-api.md §2) : 50 requêtes/minute,
// 1 500/heure et 15 000/jour, « par utilisateur ou adresse IP ». Chaque appel
// du client (client.ts) réserve d'abord une place pour son compte ; un 429
// bloque le compte pendant `Retry-After`.
//
// Limite connue : compteur EN MÉMOIRE, propre à chaque instance du serveur.
// Le suivi quotidien (lib/delivery/parcel-polling.ts) applique en plus son
// propre rythme par compte (50/min), et un 429 reste géré par le client.
//
// Le compte est identifié par l'hôte et une empreinte SHA-256 du token :
// le token lui-même n'est jamais gardé en mémoire ici.

import { createHash } from 'node:crypto'

export interface EcotrackRateWindow {
  count:    number
  windowMs: number
}

export const ECOTRACK_RATE_LIMITS: readonly EcotrackRateWindow[] = [
  { count: 50,     windowMs: 60_000 },
  { count: 1_500,  windowMs: 3_600_000 },
  { count: 15_000, windowMs: 86_400_000 },
]

/** Attente maximale acceptée pour une place ; au-delà, `acquire` échoue aussitôt. */
export const ECOTRACK_MAX_QUEUE_WAIT_MS = 15_000

export interface LimiterClock {
  now():                                  number
  sleep(ms: number, signal?: AbortSignal): Promise<void>
}

const realClock: LimiterClock = {
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'))
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); reject(new Error('aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  }),
}

/** Place refusée : le quota du compte ne se libère pas assez tôt. */
export class EcotrackQuotaError extends Error {
  constructor(readonly waitMs: number) {
    super('ecotrack_quota')
    this.name = 'EcotrackQuotaError'
  }
}

/** Clé d'un compte : hôte + empreinte du token (jamais le token). */
export function ecotrackAccountKey(host: string, apiToken: string): string {
  return `${host}|${createHash('sha256').update(apiToken).digest('hex').slice(0, 16)}`
}

export function createEcotrackLimiter(
  limits: readonly EcotrackRateWindow[] = ECOTRACK_RATE_LIMITS,
  clock:  LimiterClock = realClock,
) {
  const accounts = new Map<string, { stamps: number[]; blockedUntil: number }>()
  const longest  = Math.max(0, ...limits.map((l) => l.windowMs))

  const stateOf = (key: string) => {
    let s = accounts.get(key)
    if (!s) accounts.set(key, s = { stamps: [], blockedUntil: 0 })
    return s
  }

  /** Attente avant la prochaine place libre (0 : tout de suite). */
  function waitFor(key: string): number {
    const s = stateOf(key)
    const t = clock.now()
    while (s.stamps.length > 0 && s.stamps[0] <= t - longest) s.stamps.shift()
    let wait = Math.max(0, s.blockedUntil - t)
    for (const l of limits) {
      // Horodatages triés : ceux de la fenêtre sont en fin de tableau.
      let inWindow = 0
      for (let i = s.stamps.length - 1; i >= 0 && s.stamps[i] > t - l.windowMs; i--) inWindow++
      if (inWindow >= l.count) {
        const oldestNeeded = s.stamps[s.stamps.length - l.count]
        wait = Math.max(wait, oldestNeeded + l.windowMs - t)
      }
    }
    return wait
  }

  return {
    /**
     * Réserve une place pour ce compte. Attend si elle se libère dans
     * `maxWaitMs` ; sinon lève `EcotrackQuotaError` sans attendre. Un signal
     * interrompu pendant l'attente lève son erreur.
     */
    async acquire(key: string, options: { signal?: AbortSignal; maxWaitMs?: number } = {}): Promise<void> {
      const maxWait = options.maxWaitMs ?? ECOTRACK_MAX_QUEUE_WAIT_MS
      for (;;) {
        const wait = waitFor(key)
        if (wait <= 0) {
          stateOf(key).stamps.push(clock.now())
          return
        }
        if (wait > maxWait) throw new EcotrackQuotaError(wait)
        await clock.sleep(wait, options.signal)
      }
    },
    /** 429 reçu : plus aucune requête pour ce compte avant `ms`. */
    block(key: string, ms: number): void {
      const s = stateOf(key)
      s.blockedUntil = Math.max(s.blockedUntil, clock.now() + Math.max(0, ms))
    },
    /** Requêtes encore possibles tout de suite (tests, diagnostic). */
    remaining(key: string): number {
      waitFor(key)
      const s = stateOf(key)
      const t = clock.now()
      if (s.blockedUntil > t) return 0
      return Math.min(...limits.map((l) => l.count - s.stamps.filter((x) => x > t - l.windowMs).length))
    },
  }
}

export type EcotrackLimiter = ReturnType<typeof createEcotrackLimiter>

let shared: EcotrackLimiter = createEcotrackLimiter()

/** Limiteur partagé par tous les appels de cette instance. */
export function ecotrackLimiter(): EcotrackLimiter {
  return shared
}

/** Tests : repart d'un limiteur vierge (horloge réelle ou fournie). */
export function resetEcotrackLimiter(clock?: LimiterClock): void {
  shared = createEcotrackLimiter(ECOTRACK_RATE_LIMITS, clock)
}
