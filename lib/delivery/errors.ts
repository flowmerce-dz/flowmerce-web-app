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

export class DeliveryProviderError extends Error {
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
      return 'unknown'
  }
}
