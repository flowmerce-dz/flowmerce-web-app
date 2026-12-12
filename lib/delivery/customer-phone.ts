// lib/delivery/customer-phone.ts — Flowmerce
//
// Téléphone du client exigé par le transporteur du marchand
// (`requiresCustomerPhone` : Yalidine et Guepex masquent celui du colis). Serveur
// uniquement. Lecture en base seulement : aucun déchiffrement, aucun appel au
// transporteur.
//
// Sert au formulaire de retour (champ obligatoire, page hébergée et
// GET /api/v1/return-form) et à la soumission, qui refuse une demande sans
// téléphone AVANT ses limites de tentatives. `verifyClaimShipment` garde le
// même contrôle pour tout autre appelant.

import { prisma } from '@/lib/prisma'
import { DELIVERY_ADAPTERS } from './adapters'
import { isUsableCustomerPhone, SHIPMENT_BLOCK_MESSAGES } from './claim-verification'
import { DELIVERY_PROVIDER_KEYS } from './providers'

/**
 * Le transporteur qui vérifiera les réclamations de ce marchand exige le
 * téléphone du client. Même choix que `verifyClaimShipment` : le premier
 * transporteur du catalogue capable de vérifier un colis, avec une intégration
 * active. Une erreur de base est propagée.
 */
export async function customerPhoneRequired(vendorId: string): Promise<boolean> {
  const candidates = DELIVERY_PROVIDER_KEYS.filter((p) => DELIVERY_ADAPTERS[p].capabilities.verifyShipment)
  const rows = await prisma.deliveryIntegration.findMany({
    where:  { vendorId, isActive: true, provider: { in: candidates } },
    select: { provider: true },
  })
  const active   = new Set(rows.map((r) => r.provider))
  const provider = candidates.find((p) => active.has(p))
  return !!provider && DELIVERY_ADAPTERS[provider].requiresCustomerPhone === true
}

/**
 * Refus d'une soumission sans téléphone utilisable, si le transporteur du
 * marchand l'exige ; `null` sinon. La base n'est lue que si le téléphone
 * manque. Une erreur de base est propagée.
 */
export async function customerPhoneBlock(
  vendorId: string,
  phone:    string | null | undefined,
): Promise<{ code: 'CUSTOMER_PHONE_REQUIRED'; message: string } | null> {
  if (isUsableCustomerPhone(phone)) return null
  if (!(await customerPhoneRequired(vendorId))) return null
  return { code: 'CUSTOMER_PHONE_REQUIRED', message: SHIPMENT_BLOCK_MESSAGES.CUSTOMER_PHONE_REQUIRED }
}
