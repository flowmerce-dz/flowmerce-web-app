// Langues de l'interface. Aucune dépendance serveur : importable partout
// (composants client, proxy, tests).
//
// La langue n'est pas dans l'URL : elle vit dans un cookie. Les liens de
// retour, les URL du protocole partenaire et les API gardent donc exactement
// leurs adresses actuelles.

export const LOCALES = ['fr', 'ar', 'en'] as const
export type Locale = (typeof LOCALES)[number]

export const DEFAULT_LOCALE: Locale = 'fr'
export const LOCALE_COOKIE = 'NEXT_LOCALE'
/**
 * En-tête de requête posé par proxy.ts sur les zones non traduites (admin) :
 * elles restent en français quelle que soit la langue choisie.
 */
export const LOCALE_LOCK_HEADER = 'x-flowmerce-locale'
/** Un an : c'est une préférence, pas une donnée de session. */
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

export function localeDir(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'ar' ? 'rtl' : 'ltr'
}

/**
 * Locale passée à `Intl` pour les dates et les nombres.
 * `ar-DZ` : chiffres latins (0-9) et mois « جانفي، فيفري… » en usage en Algérie,
 * là où `ar` seul donnerait des chiffres arabes orientaux (٠-٩).
 */
export function intlLocale(locale: Locale): string {
  if (locale === 'ar') return 'ar-DZ'
  if (locale === 'en') return 'en-US'
  return 'fr-FR'
}

/**
 * Première langue prise en charge dans l'en-tête `Accept-Language`, par ordre
 * de préférence (`q`). Les variantes régionales comptent pour leur langue
 * (`ar-DZ` → `ar`, `en-GB` → `en`). Sinon : français.
 */
export function negotiateLocale(acceptLanguage: string | null | undefined): Locale {
  if (!acceptLanguage) return DEFAULT_LOCALE
  const ranked = acceptLanguage
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';')
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
      const weight = q ? Number(q.slice(2)) : 1
      return { lang: tag.trim().toLowerCase().split('-')[0], weight: Number.isFinite(weight) ? weight : 0, index }
    })
    .filter((entry) => entry.lang && entry.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
  return ranked.map((entry) => entry.lang).find(isLocale) ?? DEFAULT_LOCALE
}
