// Dates et nombres dans la langue de l'interface (chiffres latins partout,
// y compris en arabe — usage algérien ; voir intlLocale).

import { intlLocale, type Locale } from './config'

export function formatDate(date: Date | string, locale: Locale): string {
  return new Date(date).toLocaleDateString(intlLocale(locale), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Africa/Algiers',
  })
}

export function formatDateTime(date: Date | string, locale: Locale): string {
  return new Date(date).toLocaleString(intlLocale(locale), {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Africa/Algiers',
  })
}

export function formatNumber(value: number, locale: Locale, options?: Intl.NumberFormatOptions): string {
  return value.toLocaleString(intlLocale(locale), options)
}
