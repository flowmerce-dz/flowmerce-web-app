"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { acceptInvitation } from "@/lib/services/invitation";
import { getTranslations } from "next-intl/server";

type InviteErrorsT = Awaited<ReturnType<typeof getTranslations<"auth.invite.errors">>>;

// Messages dans la langue du visiteur : le schéma est construit par requête.
const passwordSchema = (t: InviteErrorsT) =>
  z
    .object({
      password: z
        .string()
        .min(8, t("min"))
        // Au-delà, bcrypt ignore les octets suivants.
        .max(72, t("max")),
      confirm: z.string(),
    })
    .refine((d) => d.password === d.confirm, {
      message: t("mismatch"),
    });

export type InviteFormState = { error?: string; expired?: boolean };

export async function acceptInvitationAction(
  token: string,
  _prev: InviteFormState,
  formData: FormData,
): Promise<InviteFormState> {
  const t = await getTranslations("auth.invite.errors");
  const parsed = passwordSchema(t).safeParse({
    password: String(formData.get("password") ?? ""),
    confirm:  String(formData.get("confirm") ?? ""),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? t("invalid") };
  }

  const result = await acceptInvitation(token, parsed.data.password);
  if (!result.ok) {
    return {
      expired: true,
      error:
        result.reason === "EXPIRED" ? t("expired") : t("notValid"),
    };
  }

  redirect("/auth/login");
}
