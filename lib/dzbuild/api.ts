// lib/dzbuild/api.ts — Flowmerce
//
// API DZBuild d'une boutique : lecture et remplacement du menu. Serveur
// uniquement. Ne lève jamais ; ni le token, ni un corps de réponse ne figure
// dans un résultat d'erreur.

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { USER_AGENT } from './oauth'

const MENUS_URL       = 'https://api.dzbuild.app/v1/store/menus'
const TIMEOUT_MS      = 10_000
const DEFAULT_MAX_TOP = 12

export interface MenuItem { url?: unknown; children?: unknown; [key: string]: unknown }
export interface MenuDocument { top: MenuItem[]; footer?: unknown; [key: string]: unknown }

export interface MenuState {
  automatic: boolean
  version:   string
  /** Document tel que reçu, champs inconnus compris : il est renvoyé en entier. */
  menus:     MenuDocument
  maxTop:    number
}

export type ApiErrorCode =
  /** Token refusé, app désinstallée ou scope manquant. */
  | 'reconnect'
  | 'conflict'
  | 'forbidden'
  | 'rate_limited'
  /** 4xx sur le contenu envoyé : rien n'a été écrit. */
  | 'rejected'
  /** Pas de réponse exploitable (réseau, délai, 5xx) : une écriture a pu passer. */
  | 'unavailable'

export type ApiResult = { ok: true; state: MenuState } | { ok: false; code: ApiErrorCode; status?: number }

const Item = z.object({}).passthrough()
const ResponseSchema = z.object({
  data: z.object({
    automatic: z.boolean(),
    version:   z.string().min(1),
    menus:     z.object({ top: z.array(Item) }).passthrough(),
    max:       z.object({ top: z.number().int().positive() }).passthrough().optional().catch(undefined),
  }),
})

function errorCode(status: number, json: unknown): ApiErrorCode {
  const error = (json as { error?: { code?: unknown; message?: unknown } } | null)?.error
  if (status === 401) return 'reconnect'
  if (status === 403) {
    const missingScope = typeof error?.message === 'string' && error.message.startsWith('Missing scope')
    return error?.code === 'app_uninstalled' || missingScope ? 'reconnect' : 'forbidden'
  }
  if (status === 409) return 'conflict'
  if (status === 429 || status === 402) return 'rate_limited' // 402 : quota mensuel de la boutique
  return status >= 500 ? 'unavailable' : 'rejected'
}

async function call(token: string, body?: { version: string; menus: MenuDocument | null }): Promise<ApiResult> {
  let res: Response
  try {
    res = await fetch(MENUS_URL, {
      method:  body ? 'PUT' : 'GET',
      headers: {
        'Accept':        'application/json',
        'Authorization': `Bearer ${token}`,
        'User-Agent':    USER_AGENT,
        // Une clé par écriture : DZBuild refuse une clé réutilisée avec un autre corps.
        ...(body && { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }),
      },
      body:     body && JSON.stringify(body),
      signal:   AbortSignal.timeout(TIMEOUT_MS),
      cache:    'no-store',
      redirect: 'error',
    })
  } catch {
    return { ok: false, code: 'unavailable' }
  }

  const { status } = res
  const json: unknown = await res.json().catch(() => null)
  if (!res.ok) return { ok: false, code: errorCode(status, json), status }

  const parsed = ResponseSchema.safeParse(json)
  if (!parsed.success) return { ok: false, code: 'unavailable', status }
  const { automatic, version, max } = parsed.data.data
  return {
    ok: true,
    state: {
      automatic,
      version,
      // Document d'origine, pas la copie de zod, qui réordonne les clés.
      menus:  (json as { data: { menus: MenuDocument } }).data.menus,
      maxTop: max?.top ?? DEFAULT_MAX_TOP,
    },
  }
}

export const readMenu = (token: string) => call(token)

/** Remplace TOUT le menu ; `null` rétablit le menu automatique. */
export const replaceMenu = (token: string, version: string, menus: MenuDocument | null) =>
  call(token, { version, menus })
