// Authentification des plateformes partenaires (client_id/secret en Basic)
// et des clés API émises pour le compte d'un partenaire.

import type { NextResponse } from 'next/server'
import type { ApiKey, PartnerApp, PartnerLink, Vendor, User } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { hashToken, safeEqual } from './crypto'
import { clientIp, parseBasicAuth, partnerError, readApiKey } from './http'
import { isPublicPlatform } from './public-platform'

export type PartnerAuthResult =
  | { ok: true; partner: PartnerApp }
  | { ok: false; response: NextResponse }

export type PartnerKeyResult =
  | { ok: true; apiKey: ApiKey; link: PartnerLink; partner: PartnerApp; vendor: Vendor & { user: User } }
  | { ok: false; response: NextResponse }

// Même réponse pour tout échec d'identification : ne révèle pas quels client_id existent.
const invalidClient = () => partnerError(401, 'invalid_client', 'Identifiants partenaire invalides')
const invalidKey = () => partnerError(401, 'invalid_key', 'Clé API invalide ou révoquée')
const notApproved = () => partnerError(403, 'partner_not_approved', "Plateforme partenaire non approuvée")
const unavailable = () =>
  partnerError(503, 'service_unavailable', 'Service temporairement indisponible', { 'Retry-After': '30' })

export async function authenticatePartner(req: Request): Promise<PartnerAuthResult> {
  const creds = parseBasicAuth(req.headers.get('authorization'))
  if (!creds) return { ok: false, response: invalidClient() }

  let partner: PartnerApp | null
  try {
    partner = await prisma.partnerApp.findUnique({ where: { clientId: creds.clientId } })
  } catch (err) {
    log.error('partner-auth.db_error', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, response: unavailable() }
  }

  // Le hachage est calculé même si le client est inconnu (temps de réponse comparable).
  const secretHash = hashToken(creds.clientSecret)
  const identified = partner !== null && (isPublicPlatform(partner.redirectUris)
    ? creds.clientSecret === ''
    : safeEqual(secretHash, partner.secretHash))
  if (!partner || !identified) {
    return { ok: false, response: invalidClient() }
  }
  if (partner.status !== 'APPROVED') return { ok: false, response: notApproved() }

  return { ok: true, partner }
}

/**
 * Portée des limites de débit. Plateforme publique : par IP, car n'importe qui peut
 * appeler sans secret et bloquerait sinon toutes les boutiques à la fois.
 */
export function partnerLimitScope(partner: PartnerApp, req: Request): string {
  return isPublicPlatform(partner.redirectUris) ? `${partner.id}:${clientIp(req) ?? 'sans-ip'}` : partner.id
}

export async function validatePartnerKey(req: Request): Promise<PartnerKeyResult> {
  const rawKey = readApiKey(req)
  if (!rawKey) return { ok: false, response: invalidKey() }

  let record
  try {
    record = await prisma.apiKey.findUnique({
      where: { key: hashToken(rawKey) },
      include: { partnerApp: true, partnerLink: true, vendor: { include: { user: true } } },
    })
  } catch (err) {
    log.error('partner-key-auth.db_error', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, response: unavailable() }
  }

  if (!record || !record.isActive || !record.partnerAppId || !record.partnerApp) {
    return { ok: false, response: invalidKey() }
  }
  const { partnerApp, partnerLink, vendor, ...apiKey } = record
  if (!partnerLink || partnerLink.status !== 'ACTIVE' || partnerLink.apiKeyId !== apiKey.id) {
    return { ok: false, response: invalidKey() }
  }
  if (partnerApp.status !== 'APPROVED') return { ok: false, response: notApproved() }
  // Le vendeur n'est pas filtré sur son statut : un vendeur en attente peut passer.
  if (vendor.user.role === 'ADMIN') {
    return { ok: false, response: partnerError(403, 'admin_account', 'Un compte administrateur ne peut pas utiliser cette API') }
  }

  return { ok: true, apiKey: apiKey as ApiKey, link: partnerLink, partner: partnerApp, vendor }
}
