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
