// Logique d'authentification de NextAuth (fournisseurs et callbacks), isolée
// de lib/auth.ts pour être testable sans démarrer NextAuth.

import { cache } from "react";
import bcrypt from "bcryptjs";
import type { Session, User } from "next-auth";
import type { JWT } from "next-auth/jwt";
import { log } from "./logger";
import { prisma } from "./prisma";
import { consumeLoginTicket } from "./partners/login-tickets";
import { checkPartnerSession } from "./partners/session";

type Credentials = Partial<Record<string, unknown>> | undefined;

/** Fournisseur « credentials » : email + mot de passe (comportement d'origine). */
export async function authorizePassword(credentials: Credentials): Promise<User | null> {
  if (!credentials?.email || !credentials?.password) return null;

  const user = await prisma.user.findUnique({
    where: { email: credentials.email as string },
    include: { vendor: true },
  });

  // Un compte créé par une plateforme n'a pas de mot de passe : refus.
  if (!user || !user.password) return null;

  const isValid = await bcrypt.compare(
    credentials.password as string,
    user.password
  );
  if (!isValid) return null;

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    vendorId: user.vendor?.id ?? null,
    vendorStatus: user.vendor?.status ?? null,
    // Même lecture que le mot de passe vérifié : un changement survenu entre-temps ferme la session.
    passwordChangedAt: user.passwordChangedAt?.getTime(),
  };
}

/** Fournisseur « partner-ticket » : ticket à usage unique émis pour une plateforme partenaire. */
export async function authorizePartnerTicket(credentials: Credentials): Promise<User | null> {
  const ticket = credentials?.ticket;
  if (typeof ticket !== "string" || !ticket) return null;

  const result = await consumeLoginTicket(ticket);
  if (!result.ok) return null;

  return {
    ...result.user,
    passwordChangedAt: result.user.passwordChangedAt?.getTime(),
    authMethod: "partner",
    partnerAppId: result.partnerAppId,
    partnerLinkId: result.linkId,
  };
}

/**
 * Base indisponible pendant la vérification d'une session partenaire : la
 * session n'est conservée que si une vérification a RÉUSSI il y a moins de
 * PARTNER_SESSION_GRACE_MS (pour qu'une coupure de quelques secondes ne
 * déconnecte pas le vendeur). Au-delà, ou sans vérification connue : fermée.
 * Pendant cette grâce, l'accès reste refusé : pages et actions protégées
 * revérifient via assertPartnerSessionActive, qui refuse sans base.
 */
export const PARTNER_SESSION_GRACE_MS = 120_000;

/**
 * Durée d'une session ouverte par un ticket, comptée depuis l'ouverture et
 * jamais prolongée par l'usage (le JWT, lui, est renouvelé à chaque lecture).
 * Flowmerce ne sait pas quelle personne de la boutique est entrée : quand le
 * propriétaire retire un accès dans l'app de la plateforme, la session déjà
 * ouverte se ferme donc au plus tard après ce délai.
 */
export const PARTNER_SESSION_MAX_MS = 12 * 60 * 60 * 1000;

/** Une seule lecture par rendu de page (layout, garde et page lisent chacun la session). */
const readPasswordChangedAt = cache((userId: string) =>
  prisma.user.findUnique({ where: { id: userId }, select: { passwordChangedAt: true } }),
);

/**
 * Vrai si le mot de passe a changé depuis l'ouverture de la session, ou si le
 * compte n'existe plus : la session doit être fermée.
 *
 * Base indisponible : on ne sait pas, la session est GARDÉE. La fermer
 * effacerait le cookie de tous les utilisateurs actifs à la moindre coupure ;
 * les pages et API protégées lisent la même base et échouent de toute façon.
 * La vérification reprend à la lecture suivante.
 */
async function passwordChangedSince(token: JWT): Promise<boolean> {
  if (!token.sub) return false;
  try {
    const user = await readPasswordChangedAt(token.sub);
    if (!user) return true;
    return (user.passwordChangedAt?.getTime() ?? null) !== (token.passwordChangedAt ?? null);
  } catch (error) {
    log.error("auth.password_check_error", {
      userId: token.sub,
      err: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
}

/**
 * Retourne `null` pour invalider la session (Auth.js efface alors le cookie) :
 * à chaque lecture d'une session partenaire, le lien doit être encore valable.
 * Sinon une liaison révoquée resterait utilisable jusqu'à l'expiration du JWT
 * (navigation côté client, routes /api/*).
 * Toute session, partenaire ou non, est aussi fermée si le mot de passe a changé
 * depuis son ouverture : une lecture par clé primaire (passwordChangedSince).
 * Jamais appelé par le proxy (auth.config.ts n'a pas ce callback) : il reste sans base.
 * `partnerCheckedAt` : date (ms) de la dernière vérification réussie.
 * `partnerOpenedAt` : date (ms) de l'ouverture ; absente (jeton d'avant cette
 * limite) ou trop ancienne, la session est fermée.
 */
export async function jwtCallback({ token, user }: { token: JWT; user?: User | null }): Promise<JWT | null> {
  if (user) {
    // Chaque champ est posé à chaque connexion : rien d'une session précédente
    // (notamment partenaire) ne survit à une nouvelle connexion.
    const isPartner = user.authMethod === "partner";
    token.role = user.role;
    token.vendorId = user.vendorId;
    token.vendorStatus = user.vendorStatus;
    token.authMethod = isPartner ? "partner" : "password";
    token.partnerAppId = isPartner ? user.partnerAppId ?? null : null;
    token.partnerLinkId = isPartner ? user.partnerLinkId ?? null : null;
    // Le ticket vient d'être consommé avec un lien valide : vérifié maintenant.
    token.partnerCheckedAt = isPartner ? Date.now() : null;
    token.partnerOpenedAt = isPartner ? Date.now() : null;
    token.passwordChangedAt = user.passwordChangedAt ?? null;
    return token;
  }

  if (token.authMethod === "partner") {
    const openedAt = token.partnerOpenedAt;
    if (typeof openedAt !== "number" || Date.now() - openedAt > PARTNER_SESSION_MAX_MS) return null;

    const check = await checkPartnerSession({
      partnerLinkId: token.partnerLinkId,
      userId:        token.sub,
    });
    if (check === "inactive") return null;
    if (check === "unavailable") {
      const checkedAt = token.partnerCheckedAt;
      const elapsed = typeof checkedAt === "number" ? Date.now() - checkedAt : Number.POSITIVE_INFINITY;
      // Date future (jeton altéré, horloge décalée) : pas de grâce.
      return elapsed >= 0 && elapsed <= PARTNER_SESSION_GRACE_MS ? token : null;
    }
    token.partnerCheckedAt = Date.now();
  }
  return (await passwordChangedSince(token)) ? null : token;
}

export async function sessionCallback({ session, token }: { session: Session; token: JWT }): Promise<Session> {
  if (session.user) {
    if (!token.sub) throw new Error('token.sub missing');
    session.user.id = token.sub;
    session.user.role = token.role;
    session.user.vendorId = token.vendorId;
    session.user.vendorStatus = token.vendorStatus;
    // Jetons émis avant l'ajout des plateformes : session par mot de passe.
    session.user.authMethod = token.authMethod ?? "password";
    session.user.partnerAppId = token.partnerAppId ?? null;
    session.user.partnerLinkId = token.partnerLinkId ?? null;
  }
  return session;
}
