"use server";

// Déconnexion d'une plateforme partenaire par le vendeur (spec §10).
// Le lien est cherché avec le vendorId de la SESSION : un identifiant d'un autre
// vendeur est traité comme inconnu, sans rien révoquer.

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getSessionServer } from "@/lib/getSession";
import { log } from "@/lib/logger";
import { revokeLink } from "@/lib/partners/links";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";

export type DisconnectResult = { ok: true } | { error: string };

const UNEXPECTED = "Service temporairement indisponible. Réessayez.";

export async function disconnectAction(linkId: string): Promise<DisconnectResult> {
  // Redirige (et lève) sans session valable : volontairement hors du try. Un vendeur
  // en attente ou suspendu peut déconnecter : il ne fait que retirer un accès.
  await checkVendorAccess({ allowBlocked: true });

  const session = await getSessionServer();
  const userId = session?.user?.id;
  if (!userId) return { error: "Non autorisé." };

  try {
    const vendor = await prisma.vendor.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!vendor) return { error: "Non autorisé." };

    const link = await prisma.partnerLink.findFirst({
      where: { id: linkId, vendorId: vendor.id },
      select: { id: true },
    });
    if (!link) return { error: "Application introuvable." };

    const h = await headers();
    const ip =
      h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || null;

    await revokeLink(linkId, { type: "VENDOR", id: userId }, ip);
    revalidatePath("/dashboard/applications");
    return { ok: true };
  } catch (err) {
    log.error("applications: déconnexion impossible", {
      userId,
      linkId,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { error: UNEXPECTED };
  }
}
