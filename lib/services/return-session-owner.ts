// lib/services/return-session-owner.ts — Flowmerce
//
// Marchand propriétaire d'une session de retour (`ret_…`). Deux origines :
//
//   · clé API (canal historique, POST /api/return-sessions) : `vendorId` est
//     l'ApiKey.id, le marchand est celui de la clé ;
//   · portail public sans compte (`/r/<publicSlug>`) : `merchantId` désigne
//     directement le marchand, aucune clé API.
//
// Même contrôle d'accès pour les deux : marchand APPROVED, et clé active pour
// le canal par clé API (comportement d'origine, inchangé).

import type { Prisma, ReturnPolicy, Vendor } from '@prisma/client'

/** `include` Prisma qui charge les deux origines possibles. */
export const RETURN_SESSION_OWNER_INCLUDE = {
  vendor:   { include: { vendor: { include: { returnPolicy: true } } } },
  merchant: { include: { returnPolicy: true } },
} satisfies Prisma.ReturnSessionInclude

type SessionWithOwner = Prisma.ReturnSessionGetPayload<{ include: typeof RETURN_SESSION_OWNER_INCLUDE }>

export type ReturnSessionOwner =
  | {
      ok:       true
      vendorId: string
      /** Clé API de la session ; null pour une session du portail. */
      apiKeyId: string | null
      vendor:   Vendor & { returnPolicy: ReturnPolicy | null }
    }
  | { ok: false; reason: 'api_key_inactive' | 'vendor_not_approved' | 'no_owner' }

export function returnSessionOwner(session: Pick<SessionWithOwner, 'vendor' | 'merchant'>): ReturnSessionOwner {
  const apiKey = session.vendor
  if (apiKey) {
    if (!apiKey.isActive) return { ok: false, reason: 'api_key_inactive' }
    if (apiKey.vendor.status !== 'APPROVED') return { ok: false, reason: 'vendor_not_approved' }
    return { ok: true, vendorId: apiKey.vendorId, apiKeyId: apiKey.id, vendor: apiKey.vendor }
  }
  const merchant = session.merchant
  if (merchant) {
    if (merchant.status !== 'APPROVED') return { ok: false, reason: 'vendor_not_approved' }
    return { ok: true, vendorId: merchant.id, apiKeyId: null, vendor: merchant }
  }
  // Exclu en base (contrainte ReturnSession_owner_check).
  return { ok: false, reason: 'no_owner' }
}
