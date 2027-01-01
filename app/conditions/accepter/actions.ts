"use server";

// Accord du marchand sur les conditions d'utilisation. La boutique vient de la
// session, jamais du navigateur.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSessionServer } from "@/lib/getSession";
import { safeLoginCallback } from "@/lib/login-callback-url";
import { log } from "@/lib/logger";
import { assertPartnerSessionActive } from "@/lib/partners/session";
import { prisma } from "@/lib/prisma";
import { recordTermsAcceptance } from "@/lib/services/vendor-terms";
import { TERMS_VERSION } from "@/lib/terms";

export type AcceptTermsState = { error?: string };

export async function acceptTermsAction(
  _prev: AcceptTermsState,
  formData: FormData,
): Promise<AcceptTermsState> {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  await assertPartnerSessionActive(session);

  const accepted = formData.get("terms");
  if (!accepted) return { error: "Cochez la case pour accepter les conditions d’utilisation." };
  if (accepted !== TERMS_VERSION) {
    return { error: "Les conditions ont changé. Rechargez la page, puis lisez la nouvelle version." };
  }

  if (session.user.role !== "ADMIN") {
    try {
      const vendor = await prisma.vendor.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      });
      if (vendor) await recordTermsAcceptance(vendor.id);
    } catch (err) {
      log.error("terms.accept_error", {
        userId: session.user.id,
        err: err instanceof Error ? err.name : "unknown",
      });
      return { error: "Service temporairement indisponible. Réessayez." };
    }
  }

  // Le navigateur a pu garder les redirections vers cet écran.
  revalidatePath("/dashboard", "layout");
  const wanted = formData.get("suite");
  redirect(safeLoginCallback(typeof wanted === "string" ? wanted : null) ?? "/dashboard");
}
