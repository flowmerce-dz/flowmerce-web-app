// Liaisons vendeur / plateforme partenaire : révocation et liste.

import type { PartnerActorType } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { recordAudit } from './audit'

/**
 * Révoque une liaison et désactive les clés actives du couple partenaire +
 * vendeur (un vendeur a au plus une liaison par partenaire).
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

/**
 * Liaisons d'un vendeur, sans aucun secret ni identifiant client. Une liaison
 * jamais activée (REVOKED sans revokedAt : consentement sans échange du code)
 * n'a jamais donné d'accès, elle n'est pas présentée comme « déconnectée ».
 */
export function listVendorLinks(vendorId: string) {
  return prisma.partnerLink.findMany({
    where: { vendorId, NOT: { status: 'REVOKED', revokedAt: null } },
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
