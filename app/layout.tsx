// app/layout.tsx — Flowmerce
//
// Root layout SANS SessionProvider.
// SessionProvider est maintenant dans app/dashboard/layout.tsx uniquement,
// ce qui évite le ClientFetchError sur les pages publiques (/auth/*, ...).
//
// Langue : choisie par cookie (sélecteur), sinon langue du navigateur — voir
// i18n/request.ts. `lang` et `dir` suivent : l'arabe passe toute la mise en
// page de droite à gauche. Les métadonnées restent en français : les URL ne
// changent pas avec la langue, et c'est la version française qui est indexée.

import type { Metadata } from 'next'
import { IBM_Plex_Sans_Arabic, Plus_Jakarta_Sans } from 'next/font/google'
import { NextIntlClientProvider } from 'next-intl'
import { getLocale, getMessages } from 'next-intl/server'
import { pickClientMessages } from '@/i18n/client-namespaces'
import { localeDir, type Locale } from '@/i18n/config'
import type { Messages } from '@/messages'
import { WebAnalytics } from '@/components/layout/WebAnalytics'
import { SITE_NAME, SITE_TAGLINE, SITE_URL } from '@/lib/seo'
import './globals.css'

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-jakarta',
  display: 'swap',
})

// Pas de préchargement : seules les pages en arabe en ont besoin, le
// navigateur ne la télécharge qu'à ce moment-là.
const arabic = IBM_Plex_Sans_Arabic({
  subsets: ['arabic'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-arabic',
  display: 'swap',
  preload: false,
})

// Valeurs par défaut, complétées page par page (lib/seo.ts). Les icônes
// viennent des fichiers app/icon.svg et app/apple-icon.tsx, l'image de
// partage de app/opengraph-image.tsx.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME} : ${SITE_TAGLINE.toLowerCase()}`,
    template: `%s | ${SITE_NAME}`,
  },
  description:
    "Décisions de retour automatisées, et un réseau anti-fraude partagé entre boutiques algériennes.",
  applicationName: SITE_NAME,
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    locale: "fr_DZ",
  },
  twitter: { card: "summary_large_image" },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const locale = (await getLocale()) as Locale
  // Seuls les textes des composants clients partent vers le navigateur.
  const clientMessages = pickClientMessages((await getMessages()) as Messages)
  return (
    <html
      lang={locale}
      dir={localeDir(locale)}
      className={`${jakarta.variable} ${arabic.variable}`}
      suppressHydrationWarning
    >
      <body className="antialiased" suppressHydrationWarning>
        <NextIntlClientProvider messages={clientMessages}>{children}</NextIntlClientProvider>
        {/* Dans le layout racine pour couvrir aussi le portail de retour et
            les pages publiques, qui n'ont pas d'autre layout commun. Les URL
            porteuses d'un jeton ou d'un identifiant y sont expurgées — voir le
            composant. */}
        <WebAnalytics />
      </body>
    </html>
  )
}