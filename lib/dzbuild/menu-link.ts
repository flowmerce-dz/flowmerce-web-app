// lib/dzbuild/menu-link.ts — Flowmerce
//
// Ajoute au menu d'une boutique DZBuild un lien vers la page de réclamation du
// marchand, et le retire. Serveur uniquement.
//
// L'état local n'est écrit qu'une fois l'état réel du menu connu : une erreur
// de DZBuild le laisse inchangé. Seule exception, un token refusé, qui marque
// la boutique « à reconnecter ».

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { decrypt } from '@/lib/crypto/encryption'
import { readMenu, replaceMenu, type ApiErrorCode, type MenuDocument, type MenuState } from './api'
import { canEditMenu } from './config'
import { dzbuildTokenContext, NO_MENU_LINK } from './connections'
import { footerHasLink, hasLink, linkHasChildren, menuFingerprint, withLink, withoutLink } from './menu-document'
import { getReturnLink } from './return-link'

const MESSAGES = {
  not_found:    'Boutique introuvable.',
  reconnect:    'DZBuild refuse l’accès à cette boutique. Reconnectez-la, puis recommencez.',
  closed:       'Connectez d’abord une société de livraison : sans elle, votre page de réclamation est fermée.',
  not_public:   'L’adresse publique de Flowmerce n’est pas configurée sur cette installation : le lien n’a pas été ajouté.',
  no_link:      'Votre lien de réclamation est en cours de préparation. Rechargez la page.',
  menu_full:    'Le menu de votre boutique est plein : rien n’a été modifié. Retirez un élément dans DZBuild, ou copiez le lien pour le placer vous-même.',
  manual:       'Retirer ce lien modifierait d’autres éléments de votre menu : rien n’a été modifié. Retirez-le vous-même dans DZBuild.',
  conflict:     'Le menu vient d’être modifié dans DZBuild. Recommencez dans un instant.',
  forbidden:    'DZBuild n’autorise pas cette modification pour cette boutique. Vérifiez l’application Flowmerce dans votre espace DZBuild.',
  rate_limited: 'Trop de demandes envoyées à DZBuild. Réessayez dans quelques minutes.',
  rejected:     'DZBuild a refusé la modification du menu. Copiez le lien pour le placer vous-même.',
  unavailable:  'DZBuild ne répond pas. Réessayez dans quelques minutes.',
} as const

export type MenuLinkError = keyof typeof MESSAGES
export type MenuLinkResult = { ok: true } | { ok: false; code: MenuLinkError; message: string }

const fail = (code: MenuLinkError): MenuLinkResult => ({ ok: false, code, message: MESSAGES[code] })

// ── Boutique ─────────────────────────────────────────────────────────────────

/** Boutique active de CE marchand. */
const findStore = (vendorId: string, connectionId: string) =>
  prisma.dzbuildConnection.findFirst({
    where:  { id: connectionId, vendorId, status: 'ACTIVE' },
    select: {
      id: true, storeId: true, accessToken: true, scopes: true,
      menuLinkUrl: true, menuWasAutomatic: true, menuFingerprint: true,
    },
  })

type Store = NonNullable<Awaited<ReturnType<typeof findStore>>>

function readToken(vendorId: string, store: Store): string | null {
  if (!store.accessToken || !canEditMenu(store.scopes)) return null
  try {
    return decrypt(store.accessToken, dzbuildTokenContext(vendorId, store.storeId))
  } catch {
    return null
  }
}

async function apiFailure(vendorId: string, store: Store, action: string, code: ApiErrorCode, status?: number) {
  log.warn('dzbuild.menu_link_failed', { vendorId, connectionId: store.id, action, code, status })
  if (code === 'reconnect') {
    // Seulement si c'est encore ce token : une reconnexion a pu le remplacer.
    await prisma.dzbuildConnection.updateMany({
      where: { id: store.id, vendorId, accessToken: store.accessToken },
      data:  { tokenRejectedAt: new Date() },
    })
  }
  return fail(code)
}

// ── Écriture ─────────────────────────────────────────────────────────────────

/** Modification à faire sur un menu lu : l'écrire, ne rien faire, ou renoncer. */
type Change = { write: MenuDocument | null } | { done: true } | { refuse: MenuLinkError }

type EditResult =
  /** `before` : menu lu juste avant l'écriture ; `after` : état réel ensuite. */
  | { ok: true; before: MenuState; after: MenuState }
  | { ok: false; refuse: MenuLinkError }
  | { ok: false; api: ApiErrorCode; status?: number }

/**
 * Lit le menu, calcule la modification, l'écrit. Menu changé entre-temps
 * (409) : tout est repris une seule fois sur le nouveau menu. Écriture sans
 * réponse exploitable : le menu est relu, et `applied` dit si elle est passée.
 */
async function editMenu(
  token:   string,
  change:  (state: MenuState) => Change,
  applied: (state: MenuState) => boolean,
): Promise<EditResult> {
  for (let attempt = 1; ; attempt++) {
    const read = await readMenu(token)
    if (!read.ok) return { ok: false, api: read.code, status: read.status }
    const before = read.state

    const next = change(before)
    if ('refuse' in next) return { ok: false, refuse: next.refuse }
    if ('done' in next) return { ok: true, before, after: before }

    const written = await replaceMenu(token, before.version, next.write)
    if (written.ok && applied(written.state)) return { ok: true, before, after: written.state }
    if (!written.ok && written.code === 'conflict' && attempt === 1) continue
    if (written.ok || written.code === 'unavailable') {
      const again = await readMenu(token)
      if (again.ok && applied(again.state)) return { ok: true, before, after: again.state }
      return { ok: false, api: 'unavailable', status: written.ok ? undefined : written.status }
    }
    return { ok: false, api: written.code, status: written.status }
  }
}

// ── Ajout ────────────────────────────────────────────────────────────────────

export async function addMenuLink(vendorId: string, connectionId: string): Promise<MenuLinkResult> {
  const store = await findStore(vendorId, connectionId)
  if (!store) return fail('not_found')

  const link = await getReturnLink(vendorId)
  if (link.status === 'unavailable') return fail('no_link')
  if (link.status !== 'ready') return fail(link.status)
  const { url } = link

  const token = readToken(vendorId, store)
  if (!token) return fail('reconnect')

  // Lien ajouté sous une ancienne adresse publique : il compte comme présent.
  const recorded = store.menuLinkUrl
  let presentUrl: string | null = null
  const result = await editMenu(
    token,
    ({ menus, maxTop }) => {
      presentUrl = [recorded, url].find((u) => u !== null && hasLink(menus, u)) ?? null
      if (presentUrl) return { done: true }
      return menus.top.length >= maxTop ? { refuse: 'menu_full' } : { write: withLink(menus, url) }
    },
    ({ menus }) => hasLink(menus, url),
  )
  if (!result.ok) {
    return 'refuse' in result ? fail(result.refuse) : apiFailure(vendorId, store, 'add', result.api, result.status)
  }

  // Déjà enregistré et toujours là : l'état d'origine du menu reste valable.
  if (presentUrl !== null && presentUrl === recorded) return { ok: true }

  // Lien déjà placé par le marchand : le menu était donc personnalisé.
  const wasAutomatic = presentUrl === null && result.before.automatic
  await prisma.dzbuildConnection.updateMany({
    where: { id: store.id, vendorId },
    data:  {
      menuLinkUrl:      url,
      menuLinkAddedAt:  new Date(),
      menuWasAutomatic: wasAutomatic,
      // Calculée sur le menu enregistré par DZBuild, après sa mise en forme.
      menuFingerprint:  wasAutomatic ? menuFingerprint(withoutLink(result.after.menus, url)) : null,
    },
  })
  log.info('dzbuild.menu_link_added', { vendorId, connectionId, alreadyPresent: presentUrl !== null })
  return { ok: true }
}

// ── Retrait ──────────────────────────────────────────────────────────────────

export async function removeMenuLink(vendorId: string, connectionId: string): Promise<MenuLinkResult> {
  const store = await findStore(vendorId, connectionId)
  if (!store) return fail('not_found')
  const url = store.menuLinkUrl
  if (!url) return { ok: true }

  const token = readToken(vendorId, store)
  if (!token) return fail('reconnect')

  const result = await editMenu(
    token,
    ({ menus }) => {
      // Déplacé dans le pied de page par le marchand : à lui de le retirer.
      if (!hasLink(menus, url)) return footerHasLink(menus, url) ? { refuse: 'manual' } : { done: true }
      if (linkHasChildren(menus, url)) return { refuse: 'manual' }
      const rest = withoutLink(menus, url)
      if (store.menuWasAutomatic && menuFingerprint(rest) === store.menuFingerprint) return { write: null }
      // DZBuild refuse un menu vide.
      return rest.top.length === 0 ? { refuse: 'manual' } : { write: rest }
    },
    ({ menus }) => !hasLink(menus, url),
  )
  if (!result.ok) {
    return 'refuse' in result ? fail(result.refuse) : apiFailure(vendorId, store, 'remove', result.api, result.status)
  }

  await prisma.dzbuildConnection.updateMany({ where: { id: store.id, vendorId }, data: NO_MENU_LINK })
  log.info('dzbuild.menu_link_removed', { vendorId, connectionId })
  return { ok: true }
}
