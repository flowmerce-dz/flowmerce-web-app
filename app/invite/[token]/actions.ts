"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { acceptInvitation } from "@/lib/services/invitation";

const PasswordSchema = z
  .object({
    password: z
      .string()
      .min(8, "8 caractères minimum.")
      // Au-delà, bcrypt ignore les octets suivants.
      .max(72, "72 caractères maximum."),
    confirm: z.string(),
  })
  .refine((d) => d.password === d.confirm, {
    message: "Les deux mots de passe ne correspondent pas.",
  });

export type InviteFormState = { error?: string; expired?: boolean };

export async function acceptInvitationAction(
  token: string,
  _prev: InviteFormState,
  formData: FormData,
): Promise<InviteFormState> {
  const parsed = PasswordSchema.safeParse({
    password: String(formData.get("password") ?? ""),
    confirm:  String(formData.get("confirm") ?? ""),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Mot de passe invalide." };
  }

  const result = await acceptInvitation(token, parsed.data.password);
  if (!result.ok) {
    return {
      expired: true,
      error:
        result.reason === "EXPIRED"
          ? "Ce lien d’invitation a expiré."
          : "Ce lien d’invitation n’est plus valide.",
    };
  }

  redirect("/auth/login");
}
