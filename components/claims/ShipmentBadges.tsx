// Pastilles de vérification du colis d'une réclamation (ClaimShipment) :
// statut de la recherche chez le transporteur, puis écarts relevés.
// Composant serveur, même forme que les pastilles du tableau des réclamations.

import type { ClaimShipmentFlag, ClaimVerificationStatus } from '@prisma/client'

const PILL = 'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold'

export const SHIPMENT_STATUS_BADGE: Record<ClaimVerificationStatus, { label: string; cls: string }> = {
  VERIFIED:         { label: 'Vérifiée ZR',       cls: 'bg-success-soft text-success' },
  PARCEL_NOT_FOUND: { label: 'Colis introuvable', cls: 'bg-warning-soft text-warning' },
  UNVERIFIED:       { label: 'Non vérifiée',      cls: 'bg-page text-body ring-1 ring-line' },
}

export const SHIPMENT_FLAG_BADGE: Record<ClaimShipmentFlag, { label: string; cls: string }> = {
  PHONE_MISMATCH:      { label: 'Téléphone non conforme', cls: 'bg-error-soft text-error' },
  PRODUCT_NOT_MATCHED: { label: 'Produit non retrouvé',   cls: 'bg-warning-soft text-warning' },
}

export function ShipmentBadges({
  status,
  flags,
}: {
  status: ClaimVerificationStatus
  flags:  readonly ClaimShipmentFlag[]
}) {
  const main = SHIPMENT_STATUS_BADGE[status]
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={`${PILL} ${main.cls}`}>{main.label}</span>
      {flags.map((f) => (
        <span key={f} className={`${PILL} ${SHIPMENT_FLAG_BADGE[f].cls}`}>
          {SHIPMENT_FLAG_BADGE[f].label}
        </span>
      ))}
    </span>
  )
}
