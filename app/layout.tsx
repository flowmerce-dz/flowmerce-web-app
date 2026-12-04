// app/layout.tsx — Flowmerce
//
// Root layout SANS SessionProvider.
// SessionProvider est maintenant dans app/dashboard/layout.tsx uniquement,
// ce qui évite le ClientFetchError sur les pages publiques (/auth/*, ...).

import type { Metadata } from 'next'
import { Plus_Jakarta_Sans } from 'next/font/google'
import { WebAnalytics } from '@/components/layout/WebAnalytics'
import { SITE_NAME, SITE_TAGLINE, SITE_URL } from '@/lib/seo'
import './globals.css'

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-jakarta',
  display: 'swap',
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

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fr" className={jakarta.variable} suppressHydrationWarning>
      <body className="antialiased" suppressHydrationWarning>
        {children}
        {/* Dans le layout racine pour couvrir aussi le portail de retour et
            les pages publiques, qui n'ont pas d'autre layout commun. Les URL
            porteuses d'un jeton ou d'un identifiant y sont expurgées — voir le
            composant. */}
        <WebAnalytics />
      </body>
    </html>
  )
}