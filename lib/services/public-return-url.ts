// lib/services/public-return-url.ts — Flowmerce
//
// Adresse absolue du portail de retour sans compte d'un marchand
// (`/r/<publicSlug>`), telle qu'affichée sur sa page profil et renvoyée aux
// plateformes partenaires (GET /api/partners/status). Serveur uniquement.

import { env } from '@/lib/env'

export function publicReturnUrl(slug: string): string {
  return `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '')}/r/${slug}`
}
