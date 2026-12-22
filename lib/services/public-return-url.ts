// lib/services/public-return-url.ts — Flowmerce
//
// Adresse publique du portail de retour d'un marchand (`/r/<publicSlug>`).

import { env } from '@/lib/env'

export function publicReturnUrl(slug: string): string {
  return `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')}/r/${slug}`
}
