// Échange du code d'autorisation (+ vérificateur PKCE) contre la clé API du vendeur.

import { z } from 'zod'
import type { PartnerApp, VendorStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { apiKeyPrefix, generateApiKey, hashApiKey } from '@/lib/utils'
import { hashToken, isValidCodeVerifier, pkceChallengeS256, safeEqual } from './crypto'
import { recordAudit } from './audit'

/** Corps de la requête (snake_case, style OAuth). Le vérificateur est contrôlé après consommation. */
export const tokenBodySchema = z.object({
  code:          z.string().min(1).max(256),
  code_verifier: z.string(),
  redirect_uri:  z.string().max(2048),
  state:         z.string().min(1).max(256),
})

export type TokenExchangeInput = z.infer<typeof tokenBodySchema>

export type TokenExchangeResult =
  | { ok: true; accessKey: string; vendor: { id: string; status: VendorStatus }; linkId: string }
  | { ok: false; code: 'invalid_grant' }

const invalidGrant = { ok: false, code: 'invalid_grant' } as const

export async function exchangeAuthCode(
  partner: PartnerApp,
  input: TokenExchangeInput,
  ip: string | null,
): Promise<TokenExchangeResult> {
  const code = await prisma.partnerAuthCode.findUnique({
    where:   { codeHash: hashToken(input.code) },
    include: { connectRequest: true, link: true },
  })
  if (!code) return invalidGrant

  // Code d'un autre partenaire : refus sans aucun effet (un partenaire ne doit
  // jamais pouvoir révoquer la clé d'un autre).
  if (code.connectRequest.partnerAppId !== partner.id || code.link.partnerAppId !== partner.id) {
    return invalidGrant
  }

  // Réutilisation (RFC 6749 §4.1.2) : la clé émise avec ce code est désactivée.
  if (code.usedAt) {
    if (code.issuedApiKeyId) {
      await prisma.apiKey.updateMany({
        where: { id: code.issuedApiKeyId, isActive: true },
        data:  { isActive: false },
      })
    }
    log.warn('partners.token.code_reuse', { grantId: code.id, linkId: code.linkId })
    await recordAudit({
      action:       'CODE_REUSE_DETECTED',
      actorType:    'PARTNER',
      actorId:      partner.id,
      partnerAppId: partner.id,
      vendorId:     code.link.vendorId,
      linkId:       code.linkId,
      ip,
      metadata:     { grantId: code.id, credentialId: code.issuedApiKeyId },
    })
    return invalidGrant
  }

  const now = new Date()
  if (code.expiresAt.getTime() <= now.getTime()) return invalidGrant

  const outcome = await prisma.$transaction(async (tx) => {
    // 1. Consommation conditionnelle : un seul échange gagne.
    const consumed = await tx.partnerAuthCode.updateMany({
      where: { id: code.id, usedAt: null, expiresAt: { gt: now } },
      data:  { usedAt: now },
    })
    if (consumed.count !== 1) return null

    // 2. Contrôles après consommation : en cas d'échec, la transaction est
    // validée (pas d'exception) pour que le code reste brûlé — un code volé
    // ne peut pas être réessayé avec d'autres vérificateurs.
    const request = code.connectRequest
    const pkceOk = isValidCodeVerifier(input.code_verifier)
      && safeEqual(pkceChallengeS256(input.code_verifier), request.codeChallenge)
    if (!pkceOk || input.redirect_uri !== request.redirectUri || !safeEqual(input.state, request.state)) {
      return null
    }

    // 3. Verrou de ligne sur le lien AVANT de lire sa clé : deux échanges
    // simultanés pour le même lien (deux codes distincts) sont sérialisés, et
    // la lecture suivante voit la clé validée par l'autre transaction.
    //   · Même boutique que celle de la demande : une autorisation plus récente
    //     pour une autre boutique rend ce code inutilisable.
    //   · Lien ACTIVE, jamais activé (revokedAt vide), ou révoqué AVANT cette
    //     autorisation. Révoqué depuis : la révocation l'emporte.
    if (!request.usedAt) return null
    const locked = await tx.partnerLink.updateMany({
      where: {
        id:               code.linkId,
        externalVendorId: request.externalVendorId,
        OR: [{ status: 'ACTIVE' }, { revokedAt: null }, { revokedAt: { lt: request.usedAt } }],
      },
      data: { lastUsedAt: now },
    })
    if (locked.count !== 1) return null

    const link = await tx.partnerLink.findUnique({
      where:   { id: code.linkId },
      include: { vendor: { select: { id: true, status: true } } },
    })
    if (!link) return null

    // 4. Nouvelle clé ; toutes les autres clés actives du partenaire pour ce
    // vendeur sont désactivées (une clé partenaire appartient à un seul lien,
    // unique par (partenaire, vendeur)) : une seule clé active par liaison.
    const accessKey = generateApiKey()
    const apiKey = await tx.apiKey.create({
      data: {
        vendorId:     link.vendorId,
        name:         `Plateforme ${partner.name}`,
        key:          hashApiKey(accessKey),
        keyPrefix:    apiKeyPrefix(accessKey),
        partnerAppId: partner.id,
      },
    })
    await tx.apiKey.updateMany({
      where: {
        vendorId:     link.vendorId,
        partnerAppId: partner.id,
        isActive:     true,
        id:           { not: apiKey.id },
      },
      data:  { isActive: false },
    })
    // 5. Le lien devient (ou reste) actif, avec cette clé.
    const firstActivation = link.status !== 'ACTIVE' && link.revokedAt === null
    await tx.partnerLink.update({
      where: { id: link.id },
      data:  {
        status:     'ACTIVE',
        revokedAt:  null,
        apiKeyId:   apiKey.id,
        lastUsedAt: now,
        ...(firstActivation && { linkedAt: now }),
      },
    })
    await tx.partnerAuthCode.update({
      where: { id: code.id },
      data:  { issuedApiKeyId: apiKey.id },
    })

    return { accessKey, vendor: link.vendor, linkId: link.id }
  })

  if (!outcome) {
    log.warn('partners.token.grant_rejected', { grantId: code.id })
    return invalidGrant
  }

  await recordAudit({
    action:       'CODE_EXCHANGED',
    actorType:    'PARTNER',
    actorId:      partner.id,
    partnerAppId: partner.id,
    vendorId:     outcome.vendor.id,
    linkId:       outcome.linkId,
    ip,
    metadata:     { grantId: code.id },
  })

  return { ok: true, accessKey: outcome.accessKey, vendor: outcome.vendor, linkId: outcome.linkId }
}
