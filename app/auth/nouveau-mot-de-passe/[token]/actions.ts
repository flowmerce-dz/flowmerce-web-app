"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { log } from "@/lib/logger";
import { newPasswordSchema, PASSWORD_MISMATCH_MESSAGE } from "@/lib/password-rules";
import { resetPassword, sendPasswordChangedEmail, type ResetPasswordResult } from "@/lib/services/password-reset";

const schema = z
  .object({ password: newPasswordSchema, confirm: z.string() })
  .refine((d) => d.password === d.confirm, { message: PASSWORD_MISMATCH_MESSAGE, path: ["confirm"] });

export type NewPasswordState = {
  /** Erreur générale ; `linkDead` : le lien ne sert plus, il faut en demander un autre. */
  error?: string;
  linkDead?: boolean;
  /** Erreurs de saisie, affichées sous chaque champ. Le jeton n'est pas consommé. */
  fieldErrors?: { password?: string; confirm?: string };
};

export async function newPasswordAction(
  token: string,
  _prev: NewPasswordState,
  formData: FormData,
): Promise<NewPasswordState> {
  const parsed = schema.safeParse({
    password: String(formData.get("password") ?? ""),
    confirm:  String(formData.get("confirm") ?? ""),
  });
  if (!parsed.success) {
    const errors = parsed.error.flatten().fieldErrors;
    return { fieldErrors: { password: errors.password?.[0], confirm: errors.confirm?.[0] } };
  }

  let result: ResetPasswordResult;
  try {
    result = await resetPassword(token, parsed.data.password);
  } catch (err) {
    log.error("password_reset.change_error", { err: err instanceof Error ? err.name : "unknown" });
    return { error: "Service temporairement indisponible. Réessayez." };
  }
  if (!result.ok) {
    return {
      linkDead: true,
      error: result.reason === "EXPIRED" ? "Ce lien a expiré." : "Ce lien n’est plus valide.",
    };
  }

  const { user, changedAt } = result;
  log.info("password_reset.changed", { userId: user.id });
  after(() => sendPasswordChangedEmail(user, changedAt));

  // Pas de connexion automatique (et hors du try : redirect lève).
  redirect("/auth/login?reset=1");
}
