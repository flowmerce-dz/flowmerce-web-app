// Sessions ouvertes par une plateforme partenaire (design §8). Serveur
// uniquement : lit la base et redirige via next/navigation.

import type { Session } from 'next-auth'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'

const SESSION_ENDED_PATH = '/connect/session-terminee'

/**
 * Résultat de la vérification d'une session partenaire :
 *   · `active`      — lien actif, partenaire validé, lien du vendeur de
 *                     l'utilisateur, utilisateur non administrateur ;
 *   · `inactive`    — l'une de ces conditions n'est plus remplie ;
 *   · `unavailable` — la base n'a pas répondu : on ne sait pas.
 *
 * `unavailable` n'est jamais traité comme un accord : chaque appelant refuse
 * l'accès (voir isPartnerSessionActive, assertPartnerSessionActive et le
 * callback jwt, qui seul tolère une courte grâce pour ne pas fermer la session).
 */
export type PartnerSessionCheck = 'active' | 'inactive' | 'unavailable'

type PartnerSessionRef = {
  partnerLinkId: string | null | undefined
  userId: string | null | undefined
}

/** Ne lève jamais. Erreur de base : `unavailable` et log `partners.session_check_error`. */
export async function checkPartnerSession({ partnerLinkId, userId }: PartnerSessionRef): Promise<PartnerSessionCheck> {
  if (!partnerLinkId || !userId) return 'inactive'

  try {
    const link = await prisma.partnerLink.findUnique({
      where: { id: partnerLinkId },
      select: {
        status:     true,
        partnerApp: { select: { status: true } },
        vendor:     { select: { userId: true, user: { select: { role: true } } } },
      },
    })
    const valid =
      !!link &&
      link.status === 'ACTIVE' &&
      link.partnerApp.status === 'APPROVED' &&
      link.vendor.userId === userId &&
      link.vendor.user.role !== 'ADMIN'
    return valid ? 'active' : 'inactive'
  } catch (error) {
    log.error('partners.session_check_error', {
      partnerLinkId,
      err: error instanceof Error ? error.message : String(error),
    })
    return 'unavailable'
  }
}

/** Vrai seulement si la session est vérifiée active : refus par défaut, y compris en panne. */
export async function isPartnerSessionActive(ref: PartnerSessionRef): Promise<boolean> {
  return (await checkPartnerSession(ref)) === 'active'
}

/**
 * Levée quand la session partenaire ne peut pas être vérifiée (base
 * indisponible) : la page ou l'action est refusée (erreur 500), sans afficher
 * « session terminée » à tort ni fermer une session peut-être encore valable.
 */
export class PartnerSessionUnavailableError extends Error {
  constructor() {
    super('partner_session_check_unavailable')
    this.name = 'PartnerSessionUnavailableError'
  }
}

/**
 * Sans effet pour une session mot de passe. Session partenaire :
 *   · lien plus valable → redirection vers la page qui ferme la session (un
 *     Server Component ne peut pas modifier les cookies) ; le callback jwt
 *     invalide déjà ces sessions, ce contrôle donne l'écran explicatif ;
 *   · vérification impossible → PartnerSessionUnavailableError : accès refusé.
 */
export async function assertPartnerSessionActive(session: Session): Promise<void> {
  if (session.user.authMethod !== 'partner') return

  const check = await checkPartnerSession({
    partnerLinkId: session.user.partnerLinkId,
    userId:        session.user.id,
  })
  if (check === 'inactive') redirect(SESSION_ENDED_PATH)
  if (check === 'unavailable') throw new PartnerSessionUnavailableError()
}

/**
 * URL de sortie après déconnexion : le site du partenaire de la session s'il
 * est en https (ou http://localhost hors production), sinon `/`. Ne lève
 * jamais : toute erreur ramène à `/`.
 */
export async function partnerSignOutUrl(session: Session): Promise<string> {
  if (session.user.authMethod !== 'partner' || !session.user.partnerAppId) return '/'

  try {
    const app = await prisma.partnerApp.findUnique({
      where: { id: session.user.partnerAppId },
      select: { website: true },
    })
    if (!app?.website) return '/'

    const url = new URL(app.website)
    if (url.protocol === 'https:') return app.website

    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    if (process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && isLocal) {
      return app.website
    }
    return '/'
  } catch {
    return '/'
  }
}
