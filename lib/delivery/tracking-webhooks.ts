// lib/delivery/tracking-webhooks.ts — Flowmerce
//
// Suivi automatique des colis : déclaration et suppression de l'endpoint de
// webhook chez le transporteur (adaptateurs en `webhook.mode === 'auto'`).
// Serveur uniquement.
//
//   · à la connexion, juste après la vérification de la clé : déclaration ;
//   · échec : l'intégration reste connectée, `webhookStatus = UNAVAILABLE`,
//     et le bouton « Activer le suivi automatique » relance la déclaration ;
//   · modification de la clé : l'ancien endpoint est supprimé, puis le
//     nouveau déclaré ;
//   · endpoint déclaré avec une autre URL que l'URL attendue (ancien format
//     sans identifiant d'intégration, domaine changé) : suivi « à réactiver »,
//     le même bouton supprime l'ancien endpoint et déclare le nouveau ;
//   · déconnexion : suppression au mieux (une erreur ne bloque rien).
//
// Le secret de signature est chiffré (AES-256-GCM, contexte propre) avant
// d'être écrit ; il n'est jamais journalisé ni renvoyé au navigateur.

import type { DeliveryProvider } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { decrypt, encrypt } from '@/lib/crypto/encryption'
import { DELIVERY_ADAPTERS } from './adapters'
import { encryptionContext, markDeliveryIntegrationUnverified } from './integrations'
import { DeliveryProviderError } from './errors'
import type { DeliveryWebhookAdapter } from './types'

export const webhookSecretContext = (vendorId: string, provider: DeliveryProvider) =>
  `delivery-webhook:${vendorId}:${provider}`

export type TrackingResult = { ok: true } | { ok: false; message: string }

const MESSAGES = {
  unsupported:  'Le suivi automatique n’est pas proposé pour ce transporteur.',
  notConfigured: 'Suivi automatique non configuré sur ce serveur. Contactez le support Flowmerce.',
  notConnected: 'Connectez d’abord votre transporteur.',
  unreadable:   'Les identifiants enregistrés ne peuvent plus être lus. Saisissez-les de nouveau avec « Modifier ».',
  unauthorized: 'Clé API refusée par le transporteur. Saisissez une nouvelle clé avec « Modifier ».',
  failed:       'Le suivi automatique n’a pas pu être activé. Réessayez dans un instant.',
} as const

function errorCode(err: unknown): string {
  return err instanceof DeliveryProviderError ? err.code : err instanceof Error ? err.name : 'unknown'
}

type AutoWebhook = Extract<DeliveryWebhookAdapter<unknown>, { mode: 'auto' }>

/** Webhook déclarable par Flowmerce via l'API du transporteur ; null sinon. */
export function autoWebhookOf(provider: DeliveryProvider): AutoWebhook | null {
  const webhook = DELIVERY_ADAPTERS[provider].webhook
  return webhook?.mode === 'auto' ? webhook : null
}

/**
 * Supprime un endpoint au mieux : jamais d'exception, seulement un journal.
 * Renvoie vrai si la suppression a abouti.
 */
export async function unregisterWebhookQuietly(
  vendorId:    string,
  provider:    DeliveryProvider,
  credentials: unknown,
  endpointId:  string,
): Promise<boolean> {
  const tracking = autoWebhookOf(provider)
  if (!tracking) return true
  try {
    await tracking.unregister(credentials, endpointId)
    log.info('delivery.webhook_unregistered', { provider, vendorId })
    return true
  } catch (err) {
    log.warn('delivery.webhook_unregister_failed', { provider, vendorId, err: errorCode(err) })
    return false
  }
}

/**
 * Déclare (ou redéclare) l'endpoint de suivi de l'intégration active du
 * marchand. Un endpoint déjà enregistré est d'abord supprimé : jamais deux
 * endpoints Flowmerce pour une même intégration. Ne lève pas sur une erreur
 * du transporteur ; une erreur de base de données est propagée.
 */
export async function registerTrackingWebhook(vendorId: string, provider: DeliveryProvider): Promise<TrackingResult> {
  const adapter  = DELIVERY_ADAPTERS[provider]
  const tracking = autoWebhookOf(provider)
  if (!tracking) return { ok: false, message: MESSAGES.unsupported }

  const row = await prisma.deliveryIntegration.findUnique({
    where:  { vendorId_provider: { vendorId, provider } },
    select: { id: true, credentials: true, isActive: true, webhookEndpointId: true },
  })
  if (!row || !row.isActive) return { ok: false, message: MESSAGES.notConnected }

  const markUnavailable = async () => {
    await prisma.deliveryIntegration.updateMany({
      where: { id: row.id, webhookEndpointId: row.webhookEndpointId },
      data:  { webhookStatus: 'UNAVAILABLE' },
    })
  }

  const url = tracking.webhookUrl(row.id)
  if (!url) {
    log.warn('delivery.webhook_not_configured', { provider, vendorId })
    await markUnavailable()
    return { ok: false, message: MESSAGES.notConfigured }
  }

  let credentials: unknown
  try {
    credentials = adapter.credentialsSchema.parse(
      JSON.parse(decrypt(row.credentials, encryptionContext(vendorId, provider))),
    )
  } catch (err) {
    log.error('delivery.credentials_unreadable', { provider, vendorId, err: err instanceof Error ? err.name : 'unknown' })
    await markUnavailable()
    return { ok: false, message: MESSAGES.unreadable }
  }

  if (row.webhookEndpointId) {
    await unregisterWebhookQuietly(vendorId, provider, credentials, row.webhookEndpointId)
  }

  let registered: { endpointId: string; secret: string }
  try {
    registered = await tracking.register(credentials, { url, integrationId: row.id })
  } catch (err) {
    const code = errorCode(err)
    log.warn('delivery.webhook_register_failed', { provider, vendorId, err: code })
    await prisma.deliveryIntegration.updateMany({
      where: { id: row.id, webhookEndpointId: row.webhookEndpointId },
      data:  { webhookEndpointId: null, webhookSecret: null, webhookUrl: null, webhookStatus: 'UNAVAILABLE' },
    })
    if (code === 'unauthorized') {
      await markDeliveryIntegrationUnverified(vendorId, provider).catch(() => {})
      return { ok: false, message: MESSAGES.unauthorized }
    }
    return { ok: false, message: MESSAGES.failed }
  }

  // Écriture conditionnée à l'endpoint lu plus haut : deux activations
  // simultanées ne laissent qu'un endpoint enregistré ; le perdant supprime
  // le sien chez le transporteur.
  const { count } = await prisma.deliveryIntegration.updateMany({
    where: { id: row.id, isActive: true, webhookEndpointId: row.webhookEndpointId },
    data:  {
      webhookEndpointId: registered.endpointId,
      webhookSecret:     encrypt(registered.secret, webhookSecretContext(vendorId, provider)),
      webhookUrl:        url,
      webhookStatus:     'ACTIVE',
    },
  })
  if (count === 0) {
    await unregisterWebhookQuietly(vendorId, provider, credentials, registered.endpointId)
    log.warn('delivery.webhook_register_superseded', { provider, vendorId })
    return { ok: true }
  }

  log.info('delivery.webhook_registered', { provider, vendorId })
  return { ok: true }
}

/** Secret de signature en clair d'une intégration ; null s'il est absent ou illisible. */
export function readWebhookSecret(
  row: { vendorId: string; provider: DeliveryProvider; webhookSecret: string | null },
): string | null {
  if (!row.webhookSecret) return null
  try {
    return decrypt(row.webhookSecret, webhookSecretContext(row.vendorId, row.provider))
  } catch (err) {
    log.error('delivery.webhook_secret_unreadable', {
      provider: row.provider,
      vendorId: row.vendorId,
      err:      err instanceof Error ? err.name : 'unknown',
    })
    return null
  }
}
