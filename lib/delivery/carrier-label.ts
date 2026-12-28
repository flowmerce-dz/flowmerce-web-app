// lib/delivery/carrier-label.ts — Flowmerce
//
// Nom du transporteur affiché au marchand et à ses clients, lu en base pour
// les plateformes partagées (Ecotrack : société choisie par le marchand,
// `DeliveryIntegration.carrierKey`). Pour les autres transporteurs, le nom du
// catalogue, sans requête. Serveur uniquement.
//
// Limite connue : le nom est celui de la société ACTUELLEMENT choisie. Un
// marchand qui change de société Ecotrack voit le nouveau nom sur ses
// anciennes réclamations.

import type { DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { DELIVERY_ADAPTERS } from './adapters'
import { deliveryCarrierLabel } from './providers'

/** Le nom dépend de la société choisie par le marchand. */
const perVendor = (provider: DeliveryProvider) => !!DELIVERY_ADAPTERS[provider].carrierKey

/** Nom affiché du transporteur de ce marchand. Erreur de base : nom du catalogue. */
export async function carrierLabel(vendorId: string, provider: DeliveryProvider): Promise<string> {
  if (!perVendor(provider)) return deliveryCarrierLabel(provider)
  try {
    const row = await prisma.deliveryIntegration.findUnique({
      where:  { vendorId_provider: { vendorId, provider } },
      select: { carrierKey: true },
    })
    return deliveryCarrierLabel(provider, row?.carrierKey)
  } catch {
    return deliveryCarrierLabel(provider)
  }
}

/**
 * Noms affichés pour plusieurs marchands (listes) : une seule requête.
 * Renvoie une fonction de lecture ; couple inconnu : nom du catalogue.
 */
export async function carrierLabels(
  pairs: ReadonlyArray<{ vendorId: string; provider: DeliveryProvider }>,
): Promise<(vendorId: string, provider: DeliveryProvider) => string> {
  const wanted = pairs.filter((p) => perVendor(p.provider))
  const keys = new Map<string, string | null>()
  if (wanted.length > 0) {
    try {
      const rows = await prisma.deliveryIntegration.findMany({
        where:  {
          vendorId: { in: [...new Set(wanted.map((p) => p.vendorId))] },
          provider: { in: [...new Set(wanted.map((p) => p.provider))] },
        },
        select: { vendorId: true, provider: true, carrierKey: true },
      })
      for (const r of rows) keys.set(`${r.vendorId}|${r.provider}`, r.carrierKey)
    } catch {
      // Noms du catalogue.
    }
  }
  return (vendorId, provider) => deliveryCarrierLabel(provider, keys.get(`${vendorId}|${provider}`))
}
