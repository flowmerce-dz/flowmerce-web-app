// Demandes de connexion préparées par les plateformes partenaires (PKCE).

import { z } from 'zod'
import type { PartnerApp, PartnerConnectRequest } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { env } from '@/lib/env'
import { generateToken, hashToken } from './crypto'
import { recordAudit } from './audit'

export const CONNECT_REQUEST_TTL_MS = 600_000

/** Corps de la requête (snake_case, style OAuth). */
export const connectRequestBodySchema = z.object({
  email:                 z.string().trim().toLowerCase().pipe(z.string().email()),
  name:                  z.string().trim().min(1).max(120),
  // Téléphone conservé tel quel (simple trim) : le format ne doit pas changer.
  phone:                 z.string().trim().min(1).max(40),
  shop_name:             z.string().trim().min(1).max(120),
  external_vendor_id:    z.string().trim().min(1).max(128),
  redirect_uri:          z.string().max(2048),
  state:                 z.string().min(8).max(256),
  code_challenge:        z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
})

export type ConnectRequestInput = z.infer<typeof connectRequestBodySchema>

export async function createConnectRequest(
  partner: PartnerApp,
  input: ConnectRequestInput,
  ip: string | null,
): Promise<{ requestToken: string; authorizeUrl: string; expiresIn: 600 }> {
  const requestToken = generateToken('fmr')
  const created = await prisma.partnerConnectRequest.create({
    data: {
      partnerAppId:     partner.id,
      tokenHash:        hashToken(requestToken),
      email:            input.email,
      name:             input.name,
      phone:            input.phone,
      shopName:         input.shop_name,
      externalVendorId: input.external_vendor_id,
      redirectUri:      input.redirect_uri,
      state:            input.state,
      codeChallenge:    input.code_challenge,
      expiresAt:        new Date(Date.now() + CONNECT_REQUEST_TTL_MS),
    },
  })

  await recordAudit({
    action:       'CONNECT_REQUEST_CREATED',
    actorType:    'PARTNER',
    actorId:      partner.id,
    partnerAppId: partner.id,
    ip,
    metadata:     { requestId: created.id, externalVendorId: input.external_vendor_id },
  })

  // new URL : une base terminée par « / » ne produit pas de « // ».
  const authorizeUrl = new URL('/connect/authorize', env.NEXT_PUBLIC_BASE_URL)
  authorizeUrl.searchParams.set('request', requestToken)

  return { requestToken, authorizeUrl: authorizeUrl.toString(), expiresIn: 600 }
}

/**
 * Charge une demande par condensat. Null si inconnue, expirée, déjà utilisée
 * ou si le partenaire n'est plus APPROVED. N'écrit rien.
 */
export async function findUsableConnectRequest(
  rawToken: string,
): Promise<(PartnerConnectRequest & { partnerApp: PartnerApp }) | null> {
  const request = await prisma.partnerConnectRequest.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: { partnerApp: true },
  })
  if (!request) return null
  if (request.usedAt) return null
  if (request.expiresAt.getTime() <= Date.now()) return null
  if (request.partnerApp.status !== 'APPROVED') return null
  return request
}
