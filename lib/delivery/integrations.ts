// lib/delivery/integrations.ts — Flowmerce
//
// Intégrations livraison d'un marchand : connexion, lecture, suppression.
// Serveur uniquement.
//
// Isolation : chaque fonction reçoit le `vendorId` du marchand CONNECTÉ, que
// l'appelant lit en base à partir de la session, et toutes les requêtes
// filtrent dessus. Aucune ne prend d'identifiant de ligne venu du navigateur.
//
// Secrets : les identifiants sont chiffrés (lib/crypto/encryption.ts) avec le
// contexte `delivery:<vendorId>:<provider>`. Ici, ils ne sont déchiffrés que
// pour produire une vue masquée ; l'usage métier passe par
// lib/delivery/credentials.ts. Ils ne sont jamais journalisés.

import type { DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { assertEncryptionKey, decrypt, encrypt, EncryptionKeyError } from '@/lib/crypto/encryption'
import { DELIVERY_ADAPTERS } from './adapters'
import type { DeliveryDisplayField } from './types'

export const encryptionContext = (vendorId: string, provider: DeliveryProvider) =>
  `delivery:${vendorId}:${provider}`

// ── Lecture ──────────────────────────────────────────────────────────────────

export interface DeliveryIntegrationView {
  provider:    DeliveryProvider
  accountName: string | null
  /** Champs masqués ; vide si les identifiants ne peuvent pas être lus. */
  fields:      DeliveryDisplayField[]
  verifiedAt:  string | null
  /** Identifiants illisibles (clé changée ou absente) : le marchand doit se reconnecter. */
  unreadable:  boolean
  /** Clé refusée par le transporteur depuis la connexion : le marchand doit se reconnecter. */
  needsReconnect: boolean
}

export async function listDeliveryIntegrations(vendorId: string): Promise<DeliveryIntegrationView[]> {
  const rows = await prisma.deliveryIntegration.findMany({
    where:  { vendorId, isActive: true },
    select: { provider: true, credentials: true, externalAccountName: true, verifiedAt: true },
  })

  return rows.map((row) => {
    let fields: DeliveryDisplayField[] = []
    let unreadable = false
    try {
      const adapter = DELIVERY_ADAPTERS[row.provider]
      const plain   = JSON.parse(decrypt(row.credentials, encryptionContext(vendorId, row.provider)))
      fields = adapter.display(adapter.credentialsSchema.parse(plain))
    } catch (err) {
      unreadable = true
      log.error('delivery.credentials_unreadable', {
        provider: row.provider,
        vendorId,
        err:      err instanceof Error ? err.name : 'unknown',
      })
    }
    return {
      provider:    row.provider,
      accountName: row.externalAccountName,
      fields,
      verifiedAt:  row.verifiedAt?.toISOString() ?? null,
      unreadable,
      needsReconnect: row.verifiedAt === null,
    }
  })
}

// ── Connexion ────────────────────────────────────────────────────────────────

export type ConnectDeliveryResult =
  | { ok: true }
  | { ok: false; message: string }

/**
 * Valide le formulaire, vérifie les identifiants auprès du transporteur, puis
 * enregistre chiffré. Aucune écriture en base si une étape échoue.
 */
export async function connectDeliveryIntegration(
  vendorId: string,
  provider: DeliveryProvider,
  input:    Record<string, string>,
): Promise<ConnectDeliveryResult> {
  const adapter = DELIVERY_ADAPTERS[provider]

  const parsed = adapter.credentialsSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Formulaire incomplet.' }
  }

  // Configuration vérifiée AVANT l'appel au transporteur : inutile de
  // solliciter son API pour ne rien pouvoir enregistrer.
  try {
    assertEncryptionKey()
  } catch (err) {
    if (!(err instanceof EncryptionKeyError)) throw err
    log.error('delivery.encryption_key_missing', { provider, err: err.message })
    return { ok: false, message: 'Configuration du serveur incomplète. Contactez le support Flowmerce.' }
  }

  const verified = await adapter.verify(parsed.data)
  if (!verified.ok) {
    log.warn('delivery.verify_failed', { provider, vendorId, reason: verified.reason })
    return { ok: false, message: verified.message }
  }

  const credentials = encrypt(JSON.stringify(parsed.data), encryptionContext(vendorId, provider))
  const now         = new Date()

  await prisma.deliveryIntegration.upsert({
    where:  { vendorId_provider: { vendorId, provider } },
    create: {
      vendorId,
      provider,
      credentials,
      externalAccountName: verified.accountName,
      isActive:            true,
      verifiedAt:          now,
    },
    update: {
      credentials,
      externalAccountName: verified.accountName,
      isActive:            true,
      verifiedAt:          now,
    },
  })

  log.info('delivery.connected', { provider, vendorId })
  return { ok: true }
}

// ── Déconnexion ──────────────────────────────────────────────────────────────

/** Supprime l'intégration de CE marchand pour ce transporteur. */
export async function deleteDeliveryIntegration(vendorId: string, provider: DeliveryProvider): Promise<void> {
  const { count } = await prisma.deliveryIntegration.deleteMany({ where: { vendorId, provider } })
  if (count > 0) log.info('delivery.disconnected', { provider, vendorId })
}

// ── Clé refusée ──────────────────────────────────────────────────────────────

/**
 * Le transporteur a refusé la clé (401) lors d'un usage métier : l'intégration
 * reste active, mais n'est plus vérifiée. La page Intégration livraison demande
 * alors au marchand de se reconnecter ; une nouvelle connexion la revérifie.
 */
export async function markDeliveryIntegrationUnverified(
  vendorId: string,
  provider: DeliveryProvider,
): Promise<void> {
  const { count } = await prisma.deliveryIntegration.updateMany({
    where: { vendorId, provider, isActive: true, verifiedAt: { not: null } },
    data:  { verifiedAt: null },
  })
  if (count > 0) log.warn('delivery.credentials_rejected', { provider, vendorId })
}
