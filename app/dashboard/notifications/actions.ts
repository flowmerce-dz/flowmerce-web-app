"use server";

// Connexion et déconnexion de Telegram pour le vendeur connecté.
//
// La boutique est toujours lue en base à partir de la session, jamais reçue
// du navigateur.

import { revalidatePath } from "next/cache";
import { getSessionServer } from "@/lib/getSession";
import { log } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import type { ConnectTelegramResult } from "@/components/telegram/ConnectTelegramButton";
import { createVendorLinkUrl, revokeVendorLink, updateVendorLinkSettings } from "@/lib/telegram/links";

async function currentVendor(): Promise<{ userId: string; vendorId: string } | null> {
  await checkVendorAccess();
  const session = await getSessionServer();
  if (!session?.user?.id) return null;
  const vendor = await prisma.vendor.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  });
  return vendor ? { userId: session.user.id, vendorId: vendor.id } : null;
}

/**
 * Lien t.me à usage unique, ouvert par le bouton dans un nouvel onglet
 * (ConnectTelegramButton). Aucune donnée du navigateur n'est lue.
 */
export async function connectTelegramAction(): Promise<ConnectTelegramResult> {
  try {
    const v = await currentVendor();
    const url = v ? await createVendorLinkUrl(v.userId, v.vendorId) : null;
    if (url) return { url };
  } catch (err) {
    // Les redirections de checkVendorAccess doivent passer.
    if (err instanceof Error && "digest" in err) throw err;
    log.error("vendor_notifications.telegram_link_error", { err: err instanceof Error ? err.name : "unknown" });
  }
  return { error: true };
}

export async function disconnectTelegramAction(formData: FormData): Promise<void> {
  const linkId = formData.get("linkId");
  try {
    const v = await currentVendor();
    if (v && typeof linkId === "string" && linkId.length <= 64) {
      await revokeVendorLink(v.vendorId, linkId);
    }
  } catch (err) {
    if (err instanceof Error && "digest" in err) throw err;
    log.error("vendor_notifications.telegram_unlink_error", { err: err instanceof Error ? err.name : "unknown" });
  }
  revalidatePath("/dashboard/notifications");
}

/** Résumé du matin et reprise après une pause, pour une liaison de CETTE boutique. */
export async function updateTelegramSettingsAction(formData: FormData): Promise<void> {
  const linkId = formData.get("linkId");
  const action = formData.get("action");
  try {
    const v = await currentVendor();
    if (v && typeof linkId === "string" && linkId.length <= 64) {
      if (action === "morning-on") await updateVendorLinkSettings(v.vendorId, linkId, { dailySummary: true });
      if (action === "morning-off") await updateVendorLinkSettings(v.vendorId, linkId, { dailySummary: false });
      if (action === "resume") await updateVendorLinkSettings(v.vendorId, linkId, { pausedUntil: null });
    }
  } catch (err) {
    if (err instanceof Error && "digest" in err) throw err;
    log.error("vendor_notifications.telegram_settings_error", { err: err instanceof Error ? err.name : "unknown" });
  }
  revalidatePath("/dashboard/notifications");
}
