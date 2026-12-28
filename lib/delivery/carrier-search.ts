// lib/delivery/carrier-search.ts — Flowmerce
//
// Recherche d'un colis chez PLUSIEURS transporteurs du même marchand :
// vérification d'une réclamation (lib/delivery/claim-verification.ts) et
// portail de retour sans compte (lib/services/public-return.ts). Serveur
// uniquement, sans accès à la base : l'appelant fournit la liste des
// transporteurs et la fonction qui en interroge un.
//
// Règles :
//   · budget TOTAL de 10 s pour toute la recherche, pas par transporteur ;
//   · société indiquée (par le client, ou celle qui a retrouvé le colis sur le
//     portail) : interrogée seule d'abord, 5 s au plus. Si sa réponse est
//     concluante (`conclusive`), les autres ne sont pas appelés ; sinon ils
//     sont interrogés en parallèle dans le temps restant. Seule connectée :
//     elle a tout le budget ;
//   · aucune société indiquée : tous en parallèle ;
//   · l'indication n'est jamais bloquante : une mauvaise société ne fait que
//     retarder les autres ;
//   · un transporteur lent ou en échec n'interrompt pas les autres. Chaque
//     appel reçoit un signal d'abandon ET une garde : un adaptateur qui
//     ignorerait le signal ne fait pas dépasser le budget.

import type { DeliveryProvider } from '@prisma/client'
import { isDeliveryProvider } from './providers'

/** Budget total d'une recherche, tous transporteurs confondus. */
export const CARRIER_SEARCH_TIMEOUT_MS = 10_000
/** Temps laissé à la société indiquée avant d'interroger les autres. */
export const HINTED_CARRIER_TIMEOUT_MS = 5_000

/**
 * Société indiquée, validée contre les transporteurs autorisés (ceux du
 * marchand, sur ce parcours). Valeur inconnue, mal formée ou hors liste :
 * `null`, sans erreur.
 */
export function validCarrierHint(value: unknown, allowed: readonly DeliveryProvider[]): DeliveryProvider | null {
  return isDeliveryProvider(value) && allowed.includes(value) ? value : null
}

export interface CarrierSearchOptions<R> {
  /** Transporteurs à interroger, dans l'ordre du catalogue. */
  providers:  readonly DeliveryProvider[]
  /** Société à interroger d'abord ; ignorée si elle n'est pas dans `providers`. */
  hint:       DeliveryProvider | null
  /** Interroge un transporteur. Ne doit pas lever. */
  query:      (provider: DeliveryProvider, signal: AbortSignal) => Promise<R>
  /** Réponse de la société indiquée qui dispense d'interroger les autres. */
  conclusive: (result: R) => boolean
  /** Réponse à retenir pour un transporteur qui n'a pas répondu à temps. */
  timedOut:   (provider: DeliveryProvider) => R
}

export interface CarrierAnswer<R> {
  provider: DeliveryProvider
  result:   R
}

/**
 * Réponses des transporteurs interrogés : la société indiquée d'abord, puis
 * les autres dans l'ordre du catalogue. Un transporteur non interrogé (la
 * société indiquée a conclu) est absent.
 */
export async function searchCarriers<R>(opts: CarrierSearchOptions<R>): Promise<CarrierAnswer<R>[]> {
  const started = Date.now()
  const hint    = opts.hint && opts.providers.includes(opts.hint) ? opts.hint : null
  const others  = opts.providers.filter((p) => p !== hint)

  if (!hint) return Promise.all(others.map((p) => ask(opts, p, CARRIER_SEARCH_TIMEOUT_MS)))

  const first = await ask(opts, hint, others.length > 0 ? HINTED_CARRIER_TIMEOUT_MS : CARRIER_SEARCH_TIMEOUT_MS)
  if (others.length === 0 || opts.conclusive(first.result)) return [first]

  const remaining = Math.max(0, CARRIER_SEARCH_TIMEOUT_MS - (Date.now() - started))
  return [first, ...await Promise.all(others.map((p) => ask(opts, p, remaining)))]
}

async function ask<R>(opts: CarrierSearchOptions<R>, provider: DeliveryProvider, ms: number): Promise<CarrierAnswer<R>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const guard = new Promise<R>((resolve) => {
    timer = setTimeout(() => resolve(opts.timedOut(provider)), ms)
  })
  try {
    const result = await Promise.race([opts.query(provider, AbortSignal.timeout(ms)), guard])
    return { provider, result }
  } finally {
    clearTimeout(timer)
  }
}
