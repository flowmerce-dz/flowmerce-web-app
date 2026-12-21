// Pastilles de vérification du colis d'une réclamation (ClaimShipment) :
// statut de la recherche chez le transporteur, puis écarts relevés.
// Composant serveur, même forme que les pastilles du tableau des réclamations.

import type { ClaimShipmentFlag, ClaimVerificationStatus, DeliveryProvider } from '@prisma/client'
import { DELIVERY_PROVIDERS } from '@/lib/delivery/providers'

const PILL = 'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold'

export const SHIPMENT_STATUS_BADGE: Record<ClaimVerificationStatus, { label: string; cls: string }> = {
  VERIFIED:         { label: 'Vérifiée',          cls: 'bg-success-soft text-success' },
  PARCEL_NOT_FOUND: { label: 'Colis introuvable', cls: 'bg-warning-soft text-warning' },
  UNVERIFIED:       { label: 'Non vérifiée',      cls: 'bg-page text-body ring-1 ring-line' },
}

export const SHIPMENT_FLAG_BADGE: Record<ClaimShipmentFlag, { label: string; cls: string }> = {
  PHONE_MISMATCH:      { label: 'Téléphone non conforme', cls: 'bg-error-soft text-error' },
  PRODUCT_NOT_MATCHED: { label: 'Produit non retrouvé',   cls: 'bg-warning-soft text-warning' },
  REFERENCE_MISMATCH:  { label: 'Référence différente',   cls: 'bg-warning-soft text-warning' },
}

/**
 * Libellé du statut : « Vérifiée » porte le nom du transporteur (« Vérifiée
 * Yalidine »). `carrierLabel` : nom propre au marchand (société Ecotrack
 * choisie, lib/delivery/carrier-label.ts) ; à défaut, celui du catalogue.
 */
export function shipmentStatusLabel(status: ClaimVerificationStatus, provider: DeliveryProvider, carrierLabel?: string): string {
  const label = SHIPMENT_STATUS_BADGE[status].label
  return status === 'VERIFIED' ? `${label} ${carrierLabel ?? DELIVERY_PROVIDERS[provider].label}` : label
}

export function ShipmentBadges({
  status,
  provider,
  flags,
  carrierLabel,
}: {
  status:   ClaimVerificationStatus
  provider: DeliveryProvider
  flags:    readonly ClaimShipmentFlag[]
  /** Nom affiché du transporteur pour ce marchand (société Ecotrack choisie). */
  carrierLabel?: string
}) {
  const main = SHIPMENT_STATUS_BADGE[status]
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={`${PILL} ${main.cls}`}>{shipmentStatusLabel(status, provider, carrierLabel)}</span>
      {flags.map((f) => (
        <span key={f} className={`${PILL} ${SHIPMENT_FLAG_BADGE[f].cls}`}>
          {SHIPMENT_FLAG_BADGE[f].label}
        </span>
      ))}
    </span>
  )
}
