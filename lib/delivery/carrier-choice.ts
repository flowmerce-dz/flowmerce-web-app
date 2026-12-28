// lib/delivery/carrier-choice.ts — Flowmerce
//
// Liste « Société de livraison » proposée au client final : portail de retour
// sans compte (/r/[slug]) et formulaire hébergé (/return/[token]). Serveur
// uniquement. Lecture en base seulement : aucun déchiffrement, aucun appel au
// transporteur.
//
// Le choix est facultatif (« Je ne sais pas » par défaut) et ne sert qu'à
// interroger d'abord la société indiquée (lib/delivery/carrier-search.ts). La
// liste n'est proposée qu'à partir de DEUX transporteurs utilisables : avec un
// seul, il n'y a rien à choisir.
//
// Elle ne figure PAS dans la définition du formulaire (buildReturnForm,
// GET /api/v1/return-form) : les plugins des boutiques en dépendent.

import type { DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { DELIVERY_ADAPTERS } from './adapters'
import { carrierLabels } from './carrier-label'
import { DELIVERY_PROVIDER_KEYS } from './providers'

export interface CarrierChoice {
  value: DeliveryProvider
  /** Nom affiché : celui de la société, jamais celui d'une plateforme (Ecotrack). */
  label: string
}

/** Choix proposés pour ces transporteurs (ordre conservé) ; moins de deux : aucun. */
export async function carrierChoices(
  vendorId:  string,
  providers: readonly DeliveryProvider[],
): Promise<CarrierChoice[]> {
  if (providers.length < 2) return []
  const label = await carrierLabels(providers.map((provider) => ({ vendorId, provider })))
  return providers.map((p) => ({ value: p, label: label(vendorId, p) }))
}

/**
 * Formulaire hébergé : transporteurs actifs du marchand capables de vérifier
 * un colis, ceux que `verifyClaimShipment` interrogera. Erreur de base propagée.
 */
export async function hostedCarrierChoices(vendorId: string): Promise<CarrierChoice[]> {
  const candidates = DELIVERY_PROVIDER_KEYS.filter((p) => DELIVERY_ADAPTERS[p].capabilities.verifyShipment)
  const rows = await prisma.deliveryIntegration.findMany({
    where:  { vendorId, isActive: true, provider: { in: candidates } },
    select: { provider: true },
  })
  const active = new Set(rows.map((r) => r.provider))
  return carrierChoices(vendorId, candidates.filter((p) => active.has(p)))
}
