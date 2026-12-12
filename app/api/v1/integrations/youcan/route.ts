// app/api/v1/integrations/youcan/route.ts — Flowmerce
//
// Liaison d'une boutique YouCan à un compte Flowmerce. Appelé par l'app YouCan
// de Flowmerce, côté serveur, avec la clé API que le marchand a copiée depuis
// son tableau de bord. La clé désigne le vendeur (keyRecord.vendor) : aucun
// vendorId n'est jamais lu dans la requête.
//
//   x-flowmerce-app-secret: <YOUCAN_APP_SECRET>   prouve que l'appel vient
//                                                 du serveur de l'app YouCan
//   Authorization: Bearer <flk_…>   (ou en-tête x-api-key)
//
//   Le secret d'application est contrôlé AVANT la clé : un appelant qui n'est
//   pas l'app n'apprend jamais si une clé est valide.
//   503  APP_NOT_CONFIGURED : YOUCAN_APP_SECRET absent, vide ou de moins de
//        32 caractères côté serveur (toute requête est alors refusée)
//   401  APP_UNAUTHORIZED : en-tête absent ou différent ; ni la base ni
//        validateApiKey ne sont sollicitées
//   401 / 403 / 503 ensuite : réponses de validateApiKey, telles quelles.
//
//   POST   Body STRICT : { storeSlug, storeName?, storeDomain? }
//          201  aucune ligne : création ACTIVE ;
//               ligne DISCONNECTED, quel que soit son vendeur : la même ligne
//               est reprise par le vendeur de la clé (décision 1a)
//          200  déjà ACTIVE pour ce vendeur : idempotent, apiKeyId = clé
//               utilisée, linkedAt inchangé
//          409  STORE_ALREADY_LINKED : ACTIVE pour un autre vendeur
//          400  INVALID_BODY : JSON invalide, champ manquant, mauvais format
//               ou clé inconnue (vendorId compris)
//
//   GET    ?storeSlug=…
//          200  la ligne du vendeur, ACTIVE ou DISCONNECTED
//          404  NOT_LINKED : aucune ligne, ou ligne d'un autre vendeur (rien
//               n'est révélé sur l'autre vendeur)
//          400  INVALID_QUERY
//
//   DELETE ?storeSlug=…
//          200  ligne du vendeur passée à DISCONNECTED, jamais supprimée ; déjà
//               DISCONNECTED : 200, disconnectedAt inchangé
//          404  NOT_LINKED ;  400  INVALID_QUERY
//
//   200/201 → { integration: { platform, storeSlug, storeName, storeDomain,
//                              status, linkedAt, disconnectedAt },
//               vendor: { companyName } }
//   Erreurs → { error, code? } ; erreur de base : 503.
//
// La logique est dans lib/services/store-integration. Les logs portent
// vendorId et storeSlug, jamais la clé ni le secret d'application.

import { NextRequest, NextResponse } from 'next/server'
import { IntegrationPlatform } from '@prisma/client'
import type { StoreIntegration } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { validateApiKey } from '@/lib/api-key-auth'
import type { ApiKeyResult } from '@/lib/api-key-auth'
import { log } from '@/lib/logger'
import {
  APP_SECRET_HEADER,
  checkAppSecret,
  getStoreLink,
  linkStore,
  parseLinkBody,
  parseStoreSlugQuery,
  toIntegrationPayload,
  unlinkStore,
} from '@/lib/services/store-integration'
import type { LinkOutcome, UnlinkOutcome } from '@/lib/services/store-integration'

const PLATFORM = IntegrationPlatform.YOUCAN

type KeyRecord = Extract<ApiKeyResult, { ok: true }>['keyRecord']

function errorResponse(status: number, error: string, code?: string) {
  return NextResponse.json(code ? { error, code } : { error }, { status })
}

const invalidBody  = (error: string) => errorResponse(400, error, 'INVALID_BODY')
const invalidQuery = (error: string) => errorResponse(400, error, 'INVALID_QUERY')
const notLinked    = () => errorResponse(404, 'Aucune liaison pour cette boutique', 'NOT_LINKED')

function integrationResponse(row: StoreIntegration, keyRecord: KeyRecord, status: 200 | 201) {
  return NextResponse.json(toIntegrationPayload(row, keyRecord.vendor.companyName), { status })
}

function unavailable(op: string, vendorId: string, storeSlug: string, err: unknown) {
  log.error('integrations.youcan.db_error', {
    op,
    vendorId,
    storeSlug,
    err: err instanceof Error ? err.message : String(err),
  })
  return NextResponse.json(
    { error: 'Service temporairement indisponible' },
    { status: 503, headers: { 'Retry-After': '30' } },
  )
}

/**
 * Contrôle le secret d'application, puis la clé API, et lance `handler` avec
 * la clé validée. lastUsedAt est écrit en tâche de fond, pendant le
 * traitement ; son échec n'a aucun effet sur la réponse.
 */
async function withAuth(
  req: NextRequest,
  handler: (keyRecord: KeyRecord) => Promise<NextResponse>,
): Promise<NextResponse> {
  // 1. L'appel vient-il du serveur de l'app YouCan ? Avant toute lecture de la
  //    clé : sans le secret, rien ne dit si une clé est valide.
  const app = checkAppSecret(req.headers.get(APP_SECRET_HEADER))
  if (!app.ok) {
    if (app.reason === 'not_configured') {
      log.error('integrations.youcan.app_secret_not_configured', { method: req.method })
      return NextResponse.json(
        { error: 'Intégration YouCan non configurée', code: 'APP_NOT_CONFIGURED' },
        { status: 503, headers: { 'Retry-After': '30' } },
      )
    }
    log.warn('integrations.youcan.app_unauthorized', { method: req.method, reason: app.reason })
    return errorResponse(401, 'Application non autorisée', 'APP_UNAUTHORIZED')
  }

  // 2. La clé API désigne le vendeur.
  const rawKey =
    req.headers.get('authorization')?.replace(/^Bearer\s+/, '') ??
    req.headers.get('x-api-key') ??
    null

  const auth = await validateApiKey(rawKey)
  if (!auth.ok) return auth.response

  const touched = prisma.apiKey.update({
    where: { id: auth.keyRecord.id },
    data:  { lastUsedAt: new Date() },
  }).catch(() => null)

  try {
    return await handler(auth.keyRecord)
  } finally {
    await touched
  }
}

export async function POST(req: NextRequest) {
  return withAuth(req, async (keyRecord) => {
    const vendorId = keyRecord.vendor.id

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return invalidBody("Le corps de la requête n'est pas un JSON valide")
    }

    const parsed = parseLinkBody(body)
    if (!parsed.ok) return invalidBody(parsed.error)
    const { storeSlug, storeName, storeDomain } = parsed.data

    let outcome: LinkOutcome
    try {
      outcome = await linkStore({ platform: PLATFORM, storeSlug, storeName, storeDomain, vendorId, apiKeyId: keyRecord.id })
    } catch (err) {
      return unavailable('link', vendorId, storeSlug, err)
    }

    switch (outcome.kind) {
      case 'created':
        log.info('integrations.youcan.linked', { vendorId, storeSlug })
        return integrationResponse(outcome.integration, keyRecord, 201)
      case 'relinked':
        log.info('integrations.youcan.relinked', { storeSlug, previousVendorId: outcome.previousVendorId, vendorId })
        return integrationResponse(outcome.integration, keyRecord, 201)
      case 'refreshed':
        log.info('integrations.youcan.refreshed', { vendorId, storeSlug })
        return integrationResponse(outcome.integration, keyRecord, 200)
      case 'unchanged':
        log.warn('integrations.youcan.link_race', { vendorId, storeSlug, result: 'same_vendor' })
        return integrationResponse(outcome.integration, keyRecord, 200)
      case 'conflict':
        log.warn('integrations.youcan.conflict', { vendorId, storeSlug, ownerVendorId: outcome.ownerVendorId, race: outcome.race })
        return errorResponse(409, 'Cette boutique est déjà liée à un autre compte Flowmerce', 'STORE_ALREADY_LINKED')
    }
  })
}

export async function GET(req: NextRequest) {
  return withAuth(req, async (keyRecord) => {
    const vendorId = keyRecord.vendor.id
    const query = parseStoreSlugQuery(req.nextUrl.searchParams.get('storeSlug'))
    if (!query.ok) return invalidQuery(query.error)
    const storeSlug = query.data

    let row: StoreIntegration | null
    try {
      row = await getStoreLink(PLATFORM, storeSlug, vendorId)
    } catch (err) {
      return unavailable('get', vendorId, storeSlug, err)
    }

    return row ? integrationResponse(row, keyRecord, 200) : notLinked()
  })
}

export async function DELETE(req: NextRequest) {
  return withAuth(req, async (keyRecord) => {
    const vendorId = keyRecord.vendor.id
    const query = parseStoreSlugQuery(req.nextUrl.searchParams.get('storeSlug'))
    if (!query.ok) return invalidQuery(query.error)
    const storeSlug = query.data

    let outcome: UnlinkOutcome
    try {
      outcome = await unlinkStore(PLATFORM, storeSlug, vendorId)
    } catch (err) {
      return unavailable('unlink', vendorId, storeSlug, err)
    }

    switch (outcome.kind) {
      case 'not_linked':
        return notLinked()
      case 'disconnected':
        log.info('integrations.youcan.unlinked', { vendorId, storeSlug })
        return integrationResponse(outcome.integration, keyRecord, 200)
      case 'unchanged':
        return integrationResponse(outcome.integration, keyRecord, 200)
    }
  })
}
