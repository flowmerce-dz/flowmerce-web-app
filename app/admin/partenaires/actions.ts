"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revokeLink } from "@/lib/partners/links";
import { invitePartner } from "@/lib/partners/portal";
import { isPublicPlatform } from "@/lib/partners/public-platform";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { log } from "@/lib/logger";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";
import {
  createPartnerApp,
  updatePartnerApp,
  setPartnerStatus,
  PartnerValidationError,
  type PartnerFieldErrors,
  type PartnerInput,
} from "@/lib/partners/admin";

export type PartnerFormState = {
  error?: string;
  fieldErrors?: PartnerFieldErrors;
  success?: boolean;
  clientId?: string;
  partnerId?: string;
} | null;

export type SimpleResult = { error?: string; success?: boolean; message?: string };

const DENIED = { error: "Accès refusé." } as const;

/** Session puis rôle relu en base : un jeton obsolète ne suffit pas. */
async function requireAdmin(): Promise<{ id: string } | null> {
  const session = await getSessionServer();
  const id = session?.user?.id;
  if (!id) return null;
  const user = await prisma.user.findUnique({ where: { id }, select: { role: true } });
  return user?.role === "ADMIN" ? { id } : null;
}

function readInput(fd: FormData): PartnerInput {
  const str = (k: string) => String(fd.get(k) ?? "");
  return {
    name: str("name"),
    contactEmail: str("contactEmail"),
    website: str("website"),
    logoUrl: str("logoUrl"),
    // Une adresse par ligne ; les blancs de saisie autour de chaque ligne sont retirés ici,
    // la validation refuse ensuite tout blanc restant.
    redirectUris: str("redirectUris")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean),
  };
}

function failure(err: unknown, op: string): { error: string; fieldErrors?: PartnerFieldErrors } {
  if (err instanceof PartnerValidationError) {
    return { error: "Veuillez corriger les champs signalés.", fieldErrors: err.fieldErrors };
  }
  // Identifiants seulement : jamais de secret dans les journaux.
  log.error("admin.partners.action_failed", { op, err: err instanceof Error ? err.name : "unknown" });
  return { error: "L'opération a échoué. Réessayez." };
}

export async function createPartnerAction(_prev: PartnerFormState, fd: FormData): Promise<PartnerFormState> {
  const admin = await requireAdmin();
  if (!admin) return DENIED;
  try {
    const { partner, clientId } = await createPartnerApp(readInput(fd), admin.id);
    revalidatePath("/admin/partenaires");
    return { success: true, clientId: partner.clientId ?? clientId, partnerId: partner.id };
  } catch (err) {
    return failure(err, "create");
  }
}

export async function updatePartnerAction(
  id: string,
  _prev: PartnerFormState,
  fd: FormData,
): Promise<PartnerFormState> {
  const admin = await requireAdmin();
  if (!admin) return DENIED;
  try {
    await updatePartnerApp(id, readInput(fd), admin.id);
    revalidatePath("/admin/partenaires");
    revalidatePath(`/admin/partenaires/${id}`);
    return { success: true };
  } catch (err) {
    return failure(err, "update");
  }
}

export async function setPartnerStatusAction(
  id: string,
  status: "APPROVED" | "SUSPENDED",
): Promise<SimpleResult> {
  const admin = await requireAdmin();
  if (!admin) return DENIED;
  if (status !== "APPROVED" && status !== "SUSPENDED") return { error: "Statut invalide." };
  try {
    await setPartnerStatus(id, status, admin.id);
    revalidatePath("/admin/partenaires");
    revalidatePath(`/admin/partenaires/${id}`);
    return { success: true };
  } catch (err) {
    return failure(err, "status");
  }
}

const INVITE_ERRORS = {
  not_found: "Application introuvable.",
  email_taken: "Cette adresse a déjà un espace partenaire (autre application). Changez l'e-mail de contact.",
  send_failed: "L'e-mail d'invitation n'a pas pu être envoyé. Réessayez.",
} as const;

/** Lien d'activation de l'espace partenaire, envoyé à l'e-mail de contact. Jamais de secret ici. */
export async function invitePartnerAction(id: string): Promise<SimpleResult> {
  const admin = await requireAdmin();
  if (!admin) return DENIED;
  try {
    const r = await invitePartner(id, admin.id);
    revalidatePath(`/admin/partenaires/${id}`);
    return r.ok ? { success: true, message: `Invitation envoyée à ${r.email}.` } : { error: INVITE_ERRORS[r.code] };
  } catch (err) {
    return failure(err, "invite");
  }
}

/**
 * Coupe la liaison d'une boutique associée frauduleusement : sa clé ne marche plus et la
 * boutique peut être reliée de nouveau. Plateforme publique seulement : les autres
 * identifient elles-mêmes leurs boutiques.
 */
export async function cutLinkAction(partnerId: string, linkId: string): Promise<SimpleResult> {
  const admin = await requireAdmin();
  if (!admin) return DENIED;
  try {
    const link = await prisma.partnerLink.findFirst({
      where: { id: linkId, partnerAppId: partnerId },
      select: { partnerApp: { select: { redirectUris: true } } },
    });
    if (!link || !isPublicPlatform(link.partnerApp.redirectUris)) return { error: "Liaison introuvable." };

    const h = await headers();
    const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || null;
    await revokeLink(linkId, { type: "ADMIN", id: admin.id }, ip);
    revalidatePath(`/admin/partenaires/${partnerId}`);
    return { success: true };
  } catch (err) {
    return failure(err, "cut-link");
  }
}

/**
 * Accepte une candidature : crée la plateforme (sans secret), relie la
 * candidature, envoie l'invitation, puis ouvre la fiche de la plateforme.
 */
export async function acceptApplicationAction(
  applicationId: string,
  _prev: PartnerFormState,
  fd: FormData,
): Promise<PartnerFormState> {
  const admin = await requireAdmin();
  if (!admin) return DENIED;
  // Candidatures : programme partenaires masqué (lib/partner-program.ts).
  if (!PARTNER_PROGRAM_ENABLED) return { error: "Les candidatures sont fermées." };
  let partnerId: string;
  try {
    const application = await prisma.partnerApplication.findUnique({
      where: { id: applicationId },
      select: { status: true, partnerAppId: true },
    });
    if (!application) return { error: "Candidature introuvable." };
    if (application.partnerAppId) return { error: "Cette candidature a déjà été acceptée." };

    const { partner } = await createPartnerApp(readInput(fd), admin.id);
    partnerId = partner.id;
    await prisma.partnerApplication.update({
      where: { id: applicationId },
      data: { status: "ACCEPTED", partnerAppId: partner.id },
    });
    const invite = await invitePartner(partner.id, admin.id);
    if (!invite.ok) log.warn("admin.partners.accept_invite_failed", { code: invite.code });
    revalidatePath("/admin/partenaires");
    revalidatePath("/admin/partenaires/demandes");
  } catch (err) {
    return failure(err, "accept");
  }
  redirect(`/admin/partenaires/${partnerId}`);
}
