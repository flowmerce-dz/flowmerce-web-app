// lib/delivery/errors.ts — Flowmerce
//
// Erreurs communes à tous les transporteurs. Chaque client de transporteur
// lève une sous-classe de `DeliveryProviderError` ; le code métier
// (lib/delivery/*.ts) ne connaît que cette classe et ses codes.

export type DeliveryErrorCode =
  /** 401 / 403 : clé invalide, expirée ou révoquée. */
  | 'unauthorized'
  /** 429 : limite de requêtes du transporteur atteinte. */
  | 'rate_limited'
  /** Erreur réseau ou 5xx. */
  | 'unreachable'
  /** Délai dépassé (celui de la requête ou celui de l'appelant). */
  | 'timeout'
  /** Autre statut, ou réponse qui n'a pas la forme attendue. */
  | 'unexpected'
  /** Recherche anti-doublon incomplète (pagination tronquée) : l'absence
   *  de résultat ne prouve pas que l'opération n'existe pas. */
  | 'search_incomplete'

/**
 * Éléments de réponse d'un code `unexpected`, pour le journal seulement :
 * jamais le corps complet, jamais un secret ni un numéro de téléphone.
 */
export interface DeliveryErrorDiagnostic {
  /**
   * Valeur de `success` dans la réponse : booléen ou nombre tel quel, chaîne
   * tronquée ; `absent` si la clé manque, `unreadable` si le corps n'est pas
   * du JSON.
   */
  success: boolean | number | string
  /** `message` (ou `error` textuel) de la réponse, nettoyé, 200 caractères au plus. */
  message: string | null
}

export class DeliveryProviderError extends Error {
  /** Renseigné par `withDiagnostic` (code `unexpected`) ; journal seulement. */
  diagnostic?: DeliveryErrorDiagnostic

  constructor(
    readonly code: DeliveryErrorCode,
    message: string,
    readonly status?: number,
    /**
     * Motif d'un refus tel que le transporteur le décrit. Affichable au
     * marchand, jamais journalisé (il peut citer une valeur envoyée).
     */
    readonly detail?: string,
    /**
     * Refus explicite du transporteur dans une réponse lisible (ex. Ecotrack
     * `success: false` en HTTP 200) : rien n'a été créé.
     */
    readonly refused: boolean = false,
  ) {
    super(message)
    this.name = 'DeliveryProviderError'
  }
}

/**
 * Demande impossible à construire avant tout appel de création (champ
 * obligatoire absent du colis d'origine…). `message` est affichable au marchand.
 */
export class OperationInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OperationInputError'
  }
}

// ── Diagnostic d'une réponse inattendue (journal seulement) ─────────────────

/** Corps de réponse qui n'est pas du JSON. */
export const UNREADABLE_BODY: unique symbol = Symbol('unreadable_body')

export const DIAGNOSTIC_MESSAGE_MAX = 200

/** Suite de chiffres assez longue pour être un téléphone (séparateurs compris). */
const PHONE_LIKE = /\+?\d[\d\s.\-()]{6,}\d/g

/**
 * Message lisible d'une réponse : `message`, sinon `error` s'il est textuel.
 * Secrets et suites de chiffres masqués, espaces réduits, 200 caractères au plus.
 */
export function diagnosticMessage(raw: unknown, secrets: readonly string[]): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const v = typeof o.message === 'string' && o.message.trim() ? o.message
    : typeof o.error === 'string' && o.error.trim() ? o.error
    : null
  if (v === null) return null
  let m = v
  for (const secret of secrets) if (secret) m = m.split(secret).join('••••')
  m = m.replace(PHONE_LIKE, '•••').replace(/\s+/g, ' ').trim()
  if (!m) return null
  return m.length > DIAGNOSTIC_MESSAGE_MAX ? `${m.slice(0, DIAGNOSTIC_MESSAGE_MAX - 1)}…` : m
}

function successOf(raw: unknown): boolean | number | string {
  if (raw === UNREADABLE_BODY) return 'unreadable'
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('success' in raw)) return 'absent'
  const v = (raw as Record<string, unknown>).success
  if (typeof v === 'boolean' || typeof v === 'number') return v
  if (typeof v === 'string') return v.slice(0, 20)
  return v === null ? 'null' : typeof v
}

/**
 * Attache à une erreur `unexpected` la valeur de `success` et le message de
 * la réponse (`raw` : JSON lu, ou `UNREADABLE_BODY`). Ne change ni le code, ni
 * le statut, ni le motif de l'erreur. Rend l'erreur, pour `throw withDiagnostic(…)`.
 */
export function withDiagnostic<E extends DeliveryProviderError>(err: E, raw: unknown, secrets: readonly string[]): E {
  if (err.code === 'unexpected') {
    err.diagnostic = {
      success: successOf(raw),
      message: raw === UNREADABLE_BODY ? null : diagnosticMessage(raw, secrets),
    }
  }
  return err
}

/** Champs de journal d'une recherche par n° de suivi en erreur `unexpected`. */
export interface TrackingLookupDiagnostic {
  httpStatus: number | null
  /** `unknown` : aucune réponse lue (erreur levée avant l'appel). */
  success:    boolean | number | string
  message:    string | null
}

/**
 * Issue `error` d'une recherche par n° de suivi. Le code est celui d'avant ;
 * seul `unexpected` porte en plus un diagnostic, pour le journal.
 */
export function trackingLookupError(err: unknown): {
  status:      'error'
  code:        DeliveryErrorCode | 'internal'
  diagnostic?: TrackingLookupDiagnostic
} {
  if (!(err instanceof DeliveryProviderError)) return { status: 'error', code: 'internal' }
  if (err.code !== 'unexpected') return { status: 'error', code: err.code }
  return {
    status:     'error',
    code:       'unexpected',
    diagnostic: {
      httpStatus: err.status ?? null,
      success:    err.diagnostic?.success ?? 'unknown',
      message:    err.diagnostic?.message ?? null,
    },
  }
}

/** Code court pour les journaux : jamais un message, jamais une donnée client. */
export function deliveryErrorCode(err: unknown): DeliveryErrorCode | 'invalid_body' | 'internal' {
  if (err instanceof DeliveryProviderError) return err.code
  if (err instanceof OperationInputError) return 'invalid_body'
  return 'internal'
}

/**
 * Issue d'un appel de CRÉATION en échec :
 *   · `failed`  : échec certain, rien n'a été créé chez le transporteur
 *                 (demande impossible à construire, 4xx de validation, clé
 *                 refusée, quota, refus explicite) ; une nouvelle tentative
 *                 est sans risque ;
 *   · `unknown` : issue inconnue (délai dépassé, réseau, 5xx, réponse
 *                 illisible ou d'une forme inattendue, toute autre erreur) :
 *                 l'opération existe peut-être. Une relance pourrait créer un
 *                 doublon (colis facturé deux fois, remboursement déduit deux
 *                 fois) : elle doit d'abord être recherchée chez le transporteur.
 * Dans le doute, `unknown`.
 */
export function createOutcome(err: unknown): 'failed' | 'unknown' {
  if (err instanceof OperationInputError) return 'failed'
  if (!(err instanceof DeliveryProviderError)) return 'unknown'
  if (err.refused) return 'failed'
  switch (err.code) {
    case 'unauthorized':
    case 'rate_limited':
      return 'failed'
    case 'unexpected':
      return err.status !== undefined && err.status >= 400 && err.status < 500 ? 'failed' : 'unknown'
    case 'timeout':
    case 'unreachable':
    case 'search_incomplete':
      return 'unknown'
  }
}
