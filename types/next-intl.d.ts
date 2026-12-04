// Clés de traduction vérifiées à la compilation, d'après le catalogue français.
import type { Locale } from '@/i18n/config'
import type messages from '@/messages/fr'

declare module 'next-intl' {
  interface AppConfig {
    Locale: Locale
    Messages: typeof messages
  }
}
