// app/auth/layout.tsx — Flowmerce
//
// Layout minimaliste pour les pages d'authentification.
// signIn() de next-auth/react ne nécessite pas SessionProvider.
//
// Jamais indexé : la page de connexion n'a rien à offrir dans Google. Pas
// d'interdiction dans robots.txt pour autant, sinon ce noindex ne serait
// jamais lu (voir app/robots.ts).

import type { Metadata } from 'next'
import { NOINDEX } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Connexion',
  robots: NOINDEX,
}

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}