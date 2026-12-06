// lib/delivery/credentials.ts — Flowmerce
//
// Identifiants déchiffrés d'une intégration livraison, pour un usage métier
// côté serveur (vérification d'une réclamation auprès du transporteur).
//
// STRICTEMENT SERVEUR. Le paquet `server-only` n'est pas installé : la garde
// ci-dessous fait échouer le module s'il est chargé dans un navigateur, et
// lib/env refuse déjà d'y livrer la clé de chiffrement. Le résultat ne doit
// jamais être renvoyé au client, sérialisé dans une réponse ni journalisé.

import type { DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { decrypt } from '@/lib/crypto/encryption'
import { ZrExpressCredentialsSchema, type ZrExpressCredentials } from './zr-express/adapter'
import { encryptionContext } from './integrations'

if (typeof window !== 'undefined') {
  throw new Error('lib/delivery/credentials est réservé au serveur.')
}

/** Forme des identifiants déchiffrés, par transporteur. */
export interface DeliveryCredentialsByProvider {
  ZR_EXPRESS: ZrExpressCredentials
}

const SCHEMAS: { [P in DeliveryProvider]: { parse(v: unknown): DeliveryCredentialsByProvider[P] } } = {
  ZR_EXPRESS: ZrExpressCredentialsSchema,
}

export type ActiveCredentialsResult<P extends DeliveryProvider> =
  | { ok: true; credentials: DeliveryCredentialsByProvider[P] }
  /**
   * `not_connected` : aucune intégration active pour ce transporteur.
   * `unreadable`    : intégration active, mais identifiants indéchiffrables
   *                   (clé de chiffrement changée ou absente).
   */
  | { ok: false; reason: 'not_connected' | 'unreadable' }

/**
 * Identifiants en clair de l'intégration ACTIVE du marchand `vendorId` pour ce
 * transporteur. `vendorId` doit venir du serveur (clé API, session), jamais
 * d'une saisie. Ne lève pas sur un déchiffrement impossible ; une erreur de
 * base de données est propagée.
 */
export async function getActiveDeliveryCredentials<P extends DeliveryProvider>(
  vendorId: string,
  provider: P,
): Promise<ActiveCredentialsResult<P>> {
  const row = await prisma.deliveryIntegration.findUnique({
    where:  { vendorId_provider: { vendorId, provider } },
    select: { credentials: true, isActive: true },
  })
  if (!row || !row.isActive) return { ok: false, reason: 'not_connected' }

  try {
    const plain = JSON.parse(decrypt(row.credentials, encryptionContext(vendorId, provider)))
    return { ok: true, credentials: SCHEMAS[provider].parse(plain) }
  } catch (err) {
    log.error('delivery.credentials_unreadable', {
      provider,
      vendorId,
      err: err instanceof Error ? err.name : 'unknown',
    })
    return { ok: false, reason: 'unreadable' }
  }
}
