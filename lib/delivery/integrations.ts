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
import { checkRateLimit } from '@/lib/rate-limit'
import { assertEncryptionKey, decrypt, encrypt, EncryptionKeyError } from '@/lib/crypto/encryption'
import { DELIVERY_ADAPTERS } from './adapters'
import type { DeliveryDisplayField } from './types'
import { autoWebhookOf, registerTrackingWebhook, unregisterWebhookQuietly } from './tracking-webhooks'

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
  /**
   * Suivi automatique des colis : `active`, `unavailable` (à relancer),
   * `outdated` (endpoint déclaré à une ancienne URL : à réactiver), ou
   * `unsupported` si le transporteur n'a pas de webhooks.
   */
  tracking: 'active' | 'unavailable' | 'outdated' | 'unsupported'
}

/**
 * État du suivi automatique. Un endpoint actif déclaré avec une autre URL que
 * celle attendue aujourd'hui (ancien format sans identifiant d'intégration,
 * base publique changée) est « à réactiver » : ZR l'appelle à une adresse qui
 * ne nous identifie plus l'intégration.
 */
function trackingState(row: {
  id: string; provider: DeliveryProvider; webhookStatus: string; webhookUrl: string | null
}): DeliveryIntegrationView['tracking'] {
  const tracking = autoWebhookOf(row.provider)
  if (!tracking) return 'unsupported'
  if (row.webhookStatus !== 'ACTIVE') return 'unavailable'
  return row.webhookUrl !== null && row.webhookUrl === tracking.webhookUrl(row.id) ? 'active' : 'outdated'
}

export async function listDeliveryIntegrations(vendorId: string): Promise<DeliveryIntegrationView[]> {
  const rows = await prisma.deliveryIntegration.findMany({
    where:  { vendorId, isActive: true },
    select: {
      id: true, provider: true, credentials: true, externalAccountName: true, verifiedAt: true,
      webhookStatus: true, webhookUrl: true,
    },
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
      tracking: trackingState(row),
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
 *
 * Suivi automatique, après la vérification : l'endpoint de l'ancienne clé est
 * supprimé (au mieux), puis un nouvel endpoint est déclaré. Son échec laisse
 * l'intégration connectée, avec le suivi « indisponible ».
 */
/** Tentatives de connexion d'un transporteur par marchand et par fenêtre. */
export const CONNECT_MAX_ATTEMPTS = 5
export const CONNECT_WINDOW_MS    = 15 * 60_000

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

  // Limite de débit AVANT l'appel au transporteur : la connexion ne sert pas
  // d'oracle pour tester des identifiants en série, ni à faire bannir l'IP
  // du serveur chez lui. Par marchand, tous transporteurs confondus.
  if (!(await checkRateLimit(`delivery-connect:${vendorId}`, CONNECT_MAX_ATTEMPTS, CONNECT_WINDOW_MS))) {
    log.warn('delivery.connect_rate_limited', { provider, vendorId })
    return { ok: false, message: 'Trop de tentatives de connexion. Réessayez dans 15 minutes.' }
  }

  const verified = await adapter.verify(parsed.data)
  if (!verified.ok) {
    log.warn('delivery.verify_failed', { provider, vendorId, reason: verified.reason })
    return { ok: false, message: verified.message }
  }

  const credentials = encrypt(JSON.stringify(parsed.data), encryptionContext(vendorId, provider))
  const now         = new Date()
  // Plateforme partagée (Ecotrack) : clé de la société choisie, en clair pour
  // l'affichage. L'URL appelée n'en dépend que via la liste côté serveur.
  const carrierKey  = adapter.carrierKey?.(parsed.data) ?? null

  // Modification de la clé : l'endpoint déclaré avec l'ancienne est supprimé
  // avant d'être oublié. Ancienne clé d'abord ; si elle est révoquée, la
  // nouvelle peut encore le supprimer quand le compte (tenant) est le même.
  if (autoWebhookOf(provider)) {
    const previous = await prisma.deliveryIntegration.findUnique({
      where:  { vendorId_provider: { vendorId, provider } },
      select: { credentials: true, webhookEndpointId: true },
    })
    if (previous?.webhookEndpointId) {
      let oldCredentials: unknown = null
      try {
        oldCredentials = adapter.credentialsSchema.parse(
          JSON.parse(decrypt(previous.credentials, encryptionContext(vendorId, provider))),
        )
      } catch {
        oldCredentials = null
      }
      const removed = oldCredentials !== null
        && await unregisterWebhookQuietly(vendorId, provider, oldCredentials, previous.webhookEndpointId)
      if (!removed) await unregisterWebhookQuietly(vendorId, provider, parsed.data, previous.webhookEndpointId)
    }
  }

  await prisma.deliveryIntegration.upsert({
    where:  { vendorId_provider: { vendorId, provider } },
    create: {
      vendorId,
      provider,
      credentials,
      externalAccountName: verified.accountName,
      carrierKey,
      isActive:            true,
      verifiedAt:          now,
    },
    update: {
      credentials,
      externalAccountName: verified.accountName,
      carrierKey,
      isActive:            true,
      verifiedAt:          now,
      webhookEndpointId:   null,
      webhookSecret:       null,
      webhookUrl:          null,
      webhookStatus:       'UNAVAILABLE',
    },
  })

  log.info('delivery.connected', { provider, vendorId })

  if (autoWebhookOf(provider)) {
    // Jamais bloquant : la connexion est acquise, le suivi peut être relancé.
    await registerTrackingWebhook(vendorId, provider).catch((err) =>
      log.error('delivery.webhook_register_error', { provider, vendorId, err: err instanceof Error ? err.name : 'unknown' }),
    )
  }
  return { ok: true }
}

// ── Déconnexion ──────────────────────────────────────────────────────────────

/**
 * Supprime l'intégration de CE marchand pour ce transporteur. L'endpoint de
 * suivi est supprimé chez le transporteur au mieux : son échec ne bloque pas
 * la déconnexion (les événements qu'il enverrait encore seraient refusés,
 * faute d'intégration).
 */
export async function deleteDeliveryIntegration(vendorId: string, provider: DeliveryProvider): Promise<void> {
  const adapter = DELIVERY_ADAPTERS[provider]
  if (autoWebhookOf(provider)) {
    const row = await prisma.deliveryIntegration.findUnique({
      where:  { vendorId_provider: { vendorId, provider } },
      select: { credentials: true, webhookEndpointId: true },
    })
    if (row?.webhookEndpointId) {
      try {
        const credentials = adapter.credentialsSchema.parse(
          JSON.parse(decrypt(row.credentials, encryptionContext(vendorId, provider))),
        )
        await unregisterWebhookQuietly(vendorId, provider, credentials, row.webhookEndpointId)
      } catch (err) {
        log.warn('delivery.webhook_unregister_failed', { provider, vendorId, err: err instanceof Error ? err.name : 'unknown' })
      }
    }
  }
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
