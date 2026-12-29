"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { revokeLink } from "@/lib/partners/links";
import { isPublicPlatform } from "@/lib/partners/public-platform";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { log } from "@/lib/logger";
import {
  createPartnerApp,
  updatePartnerApp,
  setPartnerStatus,
  rotatePartnerSecret,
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

export type SimpleResult = { error?: string; success?: boolean };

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

export type RotateSecretState = { error?: string; clientId?: string; clientSecret?: string };

const ROTATE_ERRORS = {
  not_found: "Connexion introuvable.",
  suspended: "Connexion suspendue : réactivez-la avant de générer un secret.",
  public_platform: "Cette connexion n'a pas besoin de secret.",
  changed: "La connexion vient d'être modifiée. Rechargez la page et réessayez.",
} as const;

/**
 * Génère ou remplace le client_secret. Le secret n'existe que dans la valeur de
 * retour : jamais dans un journal, une URL ou l'audit. Aucun e-mail envoyé.
 */
export async function rotateSecretAction(id: string): Promise<RotateSecretState> {
  const admin = await requireAdmin();
  if (!admin) return DENIED;
  try {
    const r = await rotatePartnerSecret(id, admin.id);
    if (!r.ok) return { error: ROTATE_ERRORS[r.code] };
    revalidatePath(`/admin/partenaires/${id}`);
    return { clientId: r.clientId, clientSecret: r.clientSecret };
  } catch (err) {
    return failure(err, "rotate-secret");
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
