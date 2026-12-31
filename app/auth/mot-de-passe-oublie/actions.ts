"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { requestPasswordReset } from "@/lib/services/password-reset";

export type ForgotPasswordState = { sent?: boolean; error?: string };

/** Même réponse que le compte existe ou non : la recherche et l'envoi suivent la réponse. */
export async function forgotPasswordAction(
  _prev: ForgotPasswordState,
  formData: FormData,
): Promise<ForgotPasswordState> {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || null;
  const result = await requestPasswordReset(
    String(formData.get("email") ?? ""),
    ip,
    (task) => after(task),
  );
  return result === "invalid_email" ? { error: "Saisissez une adresse email valide." } : { sent: true };
}
