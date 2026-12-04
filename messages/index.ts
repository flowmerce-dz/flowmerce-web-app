// Catalogues de traduction. Le français fait référence : les clés et les
// variables de l'arabe et de l'anglais doivent être identiques
// (__tests__/i18n/messages.test.ts).

import type { Locale } from '@/i18n/config'
import type fr from './fr'

export type Messages = typeof fr

const loaders: Record<Locale, () => Promise<{ default: Messages }>> = {
  fr: () => import('./fr'),
  ar: () => import('./ar'),
  en: () => import('./en'),
}

export async function loadMessages(locale: Locale): Promise<Messages> {
  return (await loaders[locale]()).default
}
