// lib/delivery/claim-refresh.ts — Flowmerce
//
// Rafraîchissement logistique à l'ouverture d'une réclamation : nouveaux états
// des colis sans webhook (lib/delivery/parcel-polling.ts) et vérification des
// opérations à l'issue inconnue (lib/delivery/operations.ts). Serveur uniquement.
//
// Réservé au marchand propriétaire : un admin consulte en lecture seule et ne
// déclenche AUCUN appel au transporteur (ni lecture de ses identifiants, ni
// écriture, ni notification). Ne lève jamais.

import { log } from '@/lib/logger'
import {
  notifyOperationCompleted,
  notifyOperationCreated,
  notifyOperationFailed,
} from '@/lib/services/logistics-notification'
import { reconcileClaimOperations } from './operations'
import { refreshClaimParcels } from './parcel-polling'

export interface ClaimViewer {
  isAdmin:  boolean
  /** Marchand connecté, lu en base depuis la session ; null pour un admin. */
  vendorId: string | null
}

/** Planifie une tâche après la réponse (`after` de next/server). */
export type Defer = (task: () => Promise<void>) => void

export async function refreshClaimLogistics(claimId: string, viewer: ClaimViewer, defer: Defer): Promise<void> {
  if (viewer.isAdmin || !viewer.vendorId) return
  try {
    const polled = await refreshClaimParcels(claimId).catch(() => null)
    for (const t of polled?.transitions ?? []) {
      if (t.to === 'COMPLETED') defer(() => notifyOperationCompleted(t.operationId, t.type))
      if (t.to === 'FAILED')    defer(() => notifyOperationFailed(t.operationId))
    }
    for (const operationId of await reconcileClaimOperations(viewer.vendorId, claimId)) {
      defer(() => notifyOperationCreated(operationId))
    }
  } catch (err) {
    log.error('delivery.claim_refresh_error', { claimId, err: err instanceof Error ? err.name : 'unknown' })
  }
}
