// Libellés traduits du vocabulaire métier (motifs, résolutions, statuts…).
//
// Les VALEURS restent celles de lib/constants.ts : elles sont stockées en
// base, envoyées au modèle ML et exposées par l'API. Seul l'affichage passe
// par le catalogue `domain`. Une valeur inconnue (ex. motif personnalisé,
// donnée ancienne) est rendue telle quelle.

import type { ClaimStatusValue, ClaimTypeValue, DocumentTypeValue, PaymentMethod, VendorDecision } from '@/lib/constants'

/** Traducteur du namespace `domain` (client : useTranslations, serveur : getTranslations). */
export type DomainTranslator = { (key: any, values?: any): string; has(key: any): boolean }

const REASON_KEYS: Record<string, string> = {
  'Produit défectueux': 'defective',
  'Produit contrefait': 'counterfeit',
  'Produit endommagé livraison': 'shippingDamage',
  "Changement d'avis": 'changeMind',
  'Panne après utilisation': 'breakdown',
  'Mauvaise taille': 'wrongSize',
  'Allergie/Réaction': 'allergy',
  'Ne correspond pas': 'mismatch',
  'Erreur de commande vendeur': 'vendorError',
  'Pièces manquantes': 'missingParts',
}

const PAYMENT_KEYS: Record<PaymentMethod, string> = {
  'Cash on Delivery': 'cod',
  Card: 'card',
  CCP: 'ccp',
  'Bank Transfer': 'bank',
}

const GENDER_KEYS: Record<string, 'male' | 'female' | 'other'> = {
  male: 'male', m: 'male', homme: 'male',
  female: 'female', f: 'female', femme: 'female',
  other: 'other', autre: 'other',
}

function lookup(t: DomainTranslator, key: string, fallback: string): string {
  return t.has(key) ? t(key) : fallback
}

export function domainLabels(t: DomainTranslator) {
  return {
    reason: (value: string) =>
      REASON_KEYS[value] ? t(`reasons.${REASON_KEYS[value]}.label`) : value,
    reasonDescription: (value: string, fallback = '') =>
      REASON_KEYS[value] ? t(`reasons.${REASON_KEYS[value]}.description`) : fallback,
    claimType: (value: ClaimTypeValue | string | null | undefined) =>
      value ? lookup(t, `claimTypes.${value}.label`, value) : t('claimTypePending'),
    claimTypeDescription: (value: string, fallback = '') =>
      lookup(t, `claimTypes.${value}.description`, fallback),
    paymentMethod: (value: string) =>
      value in PAYMENT_KEYS ? t(`paymentMethods.${PAYMENT_KEYS[value as PaymentMethod]}`) : value,
    decision: (value: VendorDecision | string) => lookup(t, `decisions.${value}`, value),
    claimStatus: (value: ClaimStatusValue | string) => lookup(t, `claimStatus.${value}`, value),
    vendorStatus: (value: string) => lookup(t, `vendorStatus.${value}`, value),
    documentType: (value: DocumentTypeValue | string) => lookup(t, `documentTypes.${value}`, value),
    /** null si absent ou « Unknown » (valeur de repli des routes d'ingestion). */
    gender: (value: unknown): string | null => {
      if (typeof value !== 'string') return null
      const raw = value.trim()
      if (!raw || raw.toLowerCase() === 'unknown') return null
      const key = GENDER_KEYS[raw.toLowerCase()]
      return key ? t(`gender.${key}`) : raw
    },
    currency: (amount: string | number) => t('currency', { amount: String(amount) }),
  }
}
