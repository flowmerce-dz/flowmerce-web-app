// Configuration next-intl par requête : langue choisie (cookie), sinon langue
// du navigateur, sinon français.

import { cookies, headers } from 'next/headers'
import { getRequestConfig } from 'next-intl/server'
import { LOCALE_COOKIE, LOCALE_LOCK_HEADER, isLocale, negotiateLocale, type Locale } from './config'
import { loadMessages } from '@/messages'

export async function resolveLocale(): Promise<Locale> {
  const requestHeaders = await headers()
  const locked = requestHeaders.get(LOCALE_LOCK_HEADER)
  if (isLocale(locked)) return locked
  const fromCookie = (await cookies()).get(LOCALE_COOKIE)?.value
  if (isLocale(fromCookie)) return fromCookie
  return negotiateLocale(requestHeaders.get('accept-language'))
}

export default getRequestConfig(async () => {
  const locale = await resolveLocale()
  return {
    locale,
    messages: await loadMessages(locale),
    // Fuseau unique : les vendeurs et leurs clients sont en Algérie.
    timeZone: 'Africa/Algiers',
  }
})
