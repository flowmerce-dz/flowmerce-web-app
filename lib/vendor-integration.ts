// Pages d'intégration du tableau de bord vendeur, selon l'origine du compte.
//
//   · Compte créé par une plateforme partenaire (Flowmerce Sites…) : il passe par
//     « Applications » ; il n'utilise pas de clés API (menu, page et API fermés).
//   · Compte classique, intégré par clés API : « Clés API » ; « Applications »
//     seulement s'il a relié une plateforme, pour pouvoir la déconnecter.
//   · Administrateur : tout reste visible.
//
// Lu en base, jamais dans la session : un compte partenaire reste partenaire
// même connecté par mot de passe.

import { prisma } from '@/lib/prisma'
import { ACTIVATED_LINK } from '@/lib/partners/links'

export type VendorIntegration = { apiKeys: boolean; applications: boolean }

export async function vendorIntegration(userId: string): Promise<VendorIntegration> {
  const user = await prisma.user.findUnique({
    where:  { id: userId },
    select: {
      role:                   true,
      createdViaPartnerAppId: true,
      vendor:                 { select: { _count: { select: { partnerLinks: { where: ACTIVATED_LINK } } } } },
    },
  })
  if (!user) return { apiKeys: false, applications: false }
  if (user.role === 'ADMIN') return { apiKeys: true, applications: true }
  if (user.createdViaPartnerAppId) return { apiKeys: false, applications: true }
  return { apiKeys: true, applications: (user.vendor?._count.partnerLinks ?? 0) > 0 }
}

/** Compte créé par une plateforme partenaire : pas de clés API. */
export async function isPartnerAccount(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { createdViaPartnerAppId: true } })
  return !!user?.createdViaPartnerAppId
}
