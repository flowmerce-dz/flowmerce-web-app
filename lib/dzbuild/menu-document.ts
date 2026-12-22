// lib/dzbuild/menu-document.ts — Flowmerce
//
// Opérations sur le document de menu DZBuild. Fonctions pures : le document
// reçu n'est jamais modifié, et tout ce qui n'est pas notre lien est repris
// tel quel.

import { createHash } from 'node:crypto'
import type { MenuDocument, MenuItem } from './api'

const LABEL = 'Réclamation · شكوى'

const childrenOf = (item: MenuItem): MenuItem[] => (Array.isArray(item.children) ? item.children : [])

/** Même adresse, à un « / » final près. */
const pointsTo = (item: MenuItem, url: string) =>
  typeof item?.url === 'string' && item.url.replace(/\/$/, '') === url.replace(/\/$/, '')

export const hasLink = (menus: MenuDocument, url: string): boolean =>
  menus.top.some((i) => pointsTo(i, url) || childrenOf(i).some((c) => pointsTo(c, url)))

export function footerHasLink(menus: MenuDocument, url: string): boolean {
  const groups = Array.isArray(menus.footer) ? menus.footer as { links?: unknown }[] : []
  return groups.some((g) => Array.isArray(g?.links) && (g.links as MenuItem[]).some((l) => pointsTo(l, url)))
}

export const withLink = (menus: MenuDocument, url: string): MenuDocument => ({
  ...menus,
  top: [...menus.top, { type: 'url', label: LABEL, ref: null, url, show_subcategories: false, children: [] }],
})

export const withoutLink = (menus: MenuDocument, url: string): MenuDocument => ({
  ...menus,
  top: menus.top.filter((i) => !pointsTo(i, url)).map((i) => {
    const children = childrenOf(i)
    const kept     = children.filter((c) => !pointsTo(c, url))
    return kept.length === children.length ? i : { ...i, children: kept }
  }),
})

/** Le marchand a rangé d'autres liens sous le nôtre : le retirer les supprimerait. */
export const linkHasChildren = (menus: MenuDocument, url: string): boolean =>
  menus.top.some((i) => pointsTo(i, url) && childrenOf(i).length > 0)

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]))
}

/** Empreinte du contenu, indépendante de l'ordre des clés. */
export const menuFingerprint = (menus: MenuDocument): string =>
  createHash('sha256').update(JSON.stringify(canonical(menus))).digest('hex')
