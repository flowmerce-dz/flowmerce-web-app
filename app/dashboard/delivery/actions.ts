"use server";

// Connexion et déconnexion d'une société de livraison pour le vendeur connecté.
//
// La boutique est toujours lue en base à partir de la session, jamais reçue
// du navigateur : un marchand ne peut agir que sur ses propres intégrations.
// Le seul paramètre venu du navigateur, le transporteur, est validé contre
// l'enum. Aucune réponse ne contient d'identifiant, même masqué.

import { revalidatePath } from "next/cache";
import { getSessionServer } from "@/lib/getSession";
import { log } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { isAvailableDeliveryProvider, isDeliveryProvider } from "@/lib/delivery/providers";
import { connectDeliveryIntegration, deleteDeliveryIntegration } from "@/lib/delivery/integrations";
import { registerTrackingWebhook } from "@/lib/delivery/tracking-webhooks";
import type { DeliveryActionResult } from "@/components/delivery/DeliveryProviderCard";

const PAGE = "/dashboard/delivery";
const GENERIC_ERROR = "Une erreur est survenue. Réessayez.";

async function currentVendorId(): Promise<string | null> {
  await checkVendorAccess();
  const session = await getSessionServer();
  if (!session?.user?.id) return null;
  const vendor = await prisma.vendor.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  });
  return vendor?.id ?? null;
}

/** Champs texte du formulaire, sans fichier ni valeur répétée. */
function textFields(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string" && !(key in out) && !key.startsWith("$ACTION")) out[key] = value;
  }
  return out;
}

export async function connectDeliveryAction(
  provider: string,
  formData: FormData,
): Promise<DeliveryActionResult> {
  // Transporteur pas encore prêt ou mis de côté (catalogue `available: false`) : connexion refusée.
  if (!isAvailableDeliveryProvider(provider)) return { ok: false, error: GENERIC_ERROR };
  try {
    const vendorId = await currentVendorId();
    if (!vendorId) return { ok: false, error: GENERIC_ERROR };

    const res = await connectDeliveryIntegration(vendorId, provider, textFields(formData));
    if (!res.ok) return { ok: false, error: res.message };
  } catch (err) {
    // Les redirections de checkVendorAccess doivent passer.
    if (err instanceof Error && "digest" in err) throw err;
    log.error("delivery.connect_error", { provider, err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
  revalidatePath(PAGE);
  return { ok: true };
}

export async function disconnectDeliveryAction(provider: string): Promise<DeliveryActionResult> {
  if (!isDeliveryProvider(provider)) return { ok: false, error: GENERIC_ERROR };
  try {
    const vendorId = await currentVendorId();
    if (!vendorId) return { ok: false, error: GENERIC_ERROR };
    await deleteDeliveryIntegration(vendorId, provider);
  } catch (err) {
    if (err instanceof Error && "digest" in err) throw err;
    log.error("delivery.disconnect_error", { provider, err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
  revalidatePath(PAGE);
  return { ok: true };
}

/** « Activer le suivi automatique » : (re)déclare l'endpoint de webhook chez le transporteur. */
export async function enableTrackingAction(provider: string): Promise<DeliveryActionResult> {
  if (!isDeliveryProvider(provider)) return { ok: false, error: GENERIC_ERROR };
  try {
    const vendorId = await currentVendorId();
    if (!vendorId) return { ok: false, error: GENERIC_ERROR };
    const res = await registerTrackingWebhook(vendorId, provider);
    revalidatePath(PAGE);
    if (!res.ok) return { ok: false, error: res.message };
  } catch (err) {
    if (err instanceof Error && "digest" in err) throw err;
    log.error("delivery.enable_tracking_error", { provider, err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
  return { ok: true };
}
