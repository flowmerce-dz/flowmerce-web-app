// Liaisons vendeur / plateforme partenaire : révocation et liste.

import type { PartnerActorType, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { recordAudit } from './audit'

/**
 * Liaisons activées au moins une fois. Une liaison jamais activée (REVOKED sans
 * revokedAt : consentement sans échange du code) n'a jamais donné d'accès : elle
 * ne compte pas et n'est pas présentée comme « déconnectée ».
 */
export const ACTIVATED_LINK = {
  NOT: { status: 'REVOKED', revokedAt: null },
} satisfies Prisma.PartnerLinkWhereInput

/**
 * Révoque une liaison et désactive les clés actives du couple partenaire +
 * vendeur (un vendeur a au plus une liaison par partenaire). Les codes pas encore
 * échangés sont supprimés : une nouvelle autorisation ne les rend pas utilisables.
 * Idempotent : `revoked: false` si la liaison était déjà révoquée (ou inconnue).
 */
export async function revokeLink(
  linkId: string,
  actor: { type: PartnerActorType; id?: string },
  ip: string | null,
): Promise<{ revoked: boolean }> {
  const changed = await prisma.$transaction(async (tx) => {
    const link = await tx.partnerLink.findUnique({
      where: { id: linkId },
      select: { partnerAppId: true, vendorId: true },
    })
    if (!link) return null

    // Avant le lien : même ordre de verrous que l'échange du code (pas d'interblocage).
    await tx.partnerAuthCode.deleteMany({ where: { linkId, usedAt: null } })

    const res = await tx.partnerLink.updateMany({
      where: { id: linkId, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: new Date() },
    })
    if (res.count === 0) return null

    await tx.apiKey.updateMany({
      where: { vendorId: link.vendorId, partnerAppId: link.partnerAppId, isActive: true },
      data: { isActive: false },
    })
    return link
  })

  if (!changed) return { revoked: false }

  await recordAudit({
    action:       'LINK_REVOKED',
    actorType:    actor.type,
    actorId:      actor.id,
    partnerAppId: changed.partnerAppId,
    vendorId:     changed.vendorId,
    linkId,
    ip,
  })
  return { revoked: true }
}

/** Liaisons d'un vendeur (activées au moins une fois), sans aucun secret ni identifiant client. */
export function listVendorLinks(vendorId: string) {
  return prisma.partnerLink.findMany({
    where: { vendorId, ...ACTIVATED_LINK },
    orderBy: { linkedAt: 'desc' },
    select: {
      id: true,
      status: true,
      linkedAt: true,
      revokedAt: true,
      lastUsedAt: true,
      externalVendorId: true,
      partnerApp: { select: { id: true, name: true, logoUrl: true, website: true, status: true } },
    },
  })
}
