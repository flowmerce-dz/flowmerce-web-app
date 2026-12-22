// lib/dzbuild/connections.ts — Flowmerce
//
// Boutiques DZBuild d'un marchand : lecture, liaison, déconnexion. Serveur
// uniquement.
//
// Isolation : chaque fonction reçoit le `vendorId` du marchand CONNECTÉ, lu en
// base à partir de la session, et filtre dessus. Les tokens sont chiffrés avec
// le contexte `dzbuild:<vendorId>:<storeId>` et ne sortent jamais de ce module.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { encrypt } from '@/lib/crypto/encryption'
import { canEditMenu } from './config'
import type { DzbuildStore } from './oauth'

export const dzbuildTokenContext = (vendorId: string, storeId: string) => `dzbuild:${vendorId}:${storeId}`

export interface DzbuildConnectionView {
  id:          string
  storeId:     string
  storeName:   string | null
  active:      boolean
  connectedAt: string
  /** Token refusé, ou connexion sans le droit de modifier le menu. */
  needsReconnect:  boolean
  /** Lien de réclamation dans le menu, dernier état connu. Null : non ajouté. */
  menuLinkAddedAt: string | null
}

export async function listDzbuildConnections(vendorId: string): Promise<DzbuildConnectionView[]> {
  const rows = await prisma.dzbuildConnection.findMany({
    where:   { vendorId },
    select:  {
      id: true, storeId: true, storeName: true, status: true, connectedAt: true,
      scopes: true, tokenRejectedAt: true, menuLinkAddedAt: true,
    },
    orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
  })
  return rows.map((r) => ({
    id:          r.id,
    storeId:     r.storeId,
    storeName:   r.storeName,
    active:      r.status === 'ACTIVE',
    connectedAt: r.connectedAt.toISOString(),
    needsReconnect:  r.status === 'ACTIVE' && (r.tokenRejectedAt !== null || !canEditMenu(r.scopes)),
    menuLinkAddedAt: r.menuLinkAddedAt?.toISOString() ?? null,
  }))
}

/** Aucun lien dans le menu. */
export const NO_MENU_LINK = {
  menuLinkUrl: null, menuLinkAddedAt: null, menuWasAutomatic: false, menuFingerprint: null,
} as const

/**
 * Relie une boutique au marchand. `false` si elle est liée activement à un
 * autre marchand.
 *
 * La règle est dans le WHERE de l'écriture, et l'index unique sur `storeId`
 * départage deux créations simultanées : pas de lecture préalable, que
 * l'écriture d'un autre marchand pourrait périmer.
 */
async function linkStore(vendorId: string, store: DzbuildStore, scopes: string[]): Promise<boolean> {
  const data = {
    vendorId,
    storeName:      store.storeName,
    installId:      store.installId,
    accessToken:    encrypt(store.accessToken, dzbuildTokenContext(vendorId, store.storeId)),
    scopes,
    status:         'ACTIVE' as const,
    connectedAt:    new Date(),
    disconnectedAt: null,
    tokenRejectedAt: null,
  }
  const takeOver = async () => {
    // Même marchand : l'état du lien ajouté au menu est conservé.
    const own = await prisma.dzbuildConnection.updateMany({ where: { storeId: store.storeId, vendorId }, data })
    if (own.count > 0) return true
    const released = await prisma.dzbuildConnection.updateMany({
      where: { storeId: store.storeId, status: 'DISCONNECTED' },
      data:  { ...data, ...NO_MENU_LINK },
    })
    return released.count > 0
  }

  if (await takeOver()) return true
  try {
    await prisma.dzbuildConnection.create({ data: { ...data, storeId: store.storeId } })
    return true
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'P2002') throw err
    // La ligne existe : liée ailleurs, ou créée à l'instant par ce même marchand.
    return takeOver()
  }
}

export interface LinkSummary { linked: number; conflicts: number; failed: number }

/** Relie chaque boutique avec son propre token. L'échec de l'une ne perd pas les autres. */
export async function linkDzbuildStores(
  vendorId: string,
  stores:   DzbuildStore[],
  scopes:   string[],
): Promise<LinkSummary> {
  const summary: LinkSummary = { linked: 0, conflicts: 0, failed: 0 }
  for (const store of stores) {
    try {
      if (await linkStore(vendorId, store, scopes)) {
        summary.linked++
      } else {
        summary.conflicts++
        log.warn('dzbuild.store_linked_elsewhere', { vendorId, storeId: store.storeId })
      }
    } catch (err) {
      summary.failed++
      log.error('dzbuild.store_save_failed', {
        vendorId, storeId: store.storeId, err: err instanceof Error ? err.name : 'unknown',
      })
    }
  }
  log.info('dzbuild.connected', { vendorId, ...summary })
  return summary
}

/** Efface le token d'une boutique de CE marchand. `false` si elle n'est pas à lui. */
export async function disconnectDzbuildStore(vendorId: string, connectionId: string): Promise<boolean> {
  const { count } = await prisma.dzbuildConnection.updateMany({
    where: { id: connectionId, vendorId },
    data:  { accessToken: null, status: 'DISCONNECTED', disconnectedAt: new Date() },
  })
  if (count > 0) log.info('dzbuild.disconnected', { vendorId, connectionId })
  return count > 0
}
