// lib/dzbuild/return-link.ts — Flowmerce
//
// Page publique de réclamation du marchand (/r/<slug>), vue depuis la carte
// DZBuild : son adresse, et si elle peut être ajoutée au menu d'une boutique.
// Serveur uniquement.

import { ensureVendorPublicSlug } from '@/lib/services/public-slug'
import { findPortalVendor } from '@/lib/services/public-return'
import { publicReturnUrl } from '@/lib/services/public-return-url'

export type ReturnLink =
  | { status: 'ready'; url: string }
  /** Page fermée : aucun transporteur capable de retrouver un colis. */
  | { status: 'closed'; url: string }
  /** Adresse locale ou sans HTTPS : jamais publiée dans une vraie boutique. */
  | { status: 'not_public'; url: string }
  | { status: 'unavailable'; url: null }

function isPublicUrl(url: string): boolean {
  const { protocol, hostname } = new URL(url)
  return protocol === 'https:' && hostname.includes('.') && !/^[\d.]+$/.test(hostname)
}

export async function getReturnLink(vendorId: string): Promise<ReturnLink> {
  const slug = await ensureVendorPublicSlug(vendorId).catch(() => null)
  if (!slug) return { status: 'unavailable', url: null }
  const url = publicReturnUrl(slug)
  if (!isPublicUrl(url)) return { status: 'not_public', url }
  // Même règle que la page elle-même.
  return { status: (await findPortalVendor(slug)).status === 'open' ? 'ready' : 'closed', url }
}
