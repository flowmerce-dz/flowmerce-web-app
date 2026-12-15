"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { acceptInvitation } from "@/lib/services/invitation";
import { vendorCategoriesSchema } from "@/lib/vendor-categories";

const ActivationSchema = z
  .object({
    password: z
      .string()
      .min(8, "8 caractères minimum.")
      // Au-delà, bcrypt ignore les octets suivants.
      .max(72, "72 caractères maximum."),
    confirm: z.string(),
    categories: vendorCategoriesSchema,
  })
  .refine((d) => d.password === d.confirm, {
    message: "Les deux mots de passe ne correspondent pas.",
    path: ["confirm"],
  });

export type InviteFieldErrors = Partial<Record<"password" | "confirm" | "categories", string>>;

export type InviteFormState = {
  /** Erreur générale : lien expiré ou déjà utilisé. */
  error?: string;
  expired?: boolean;
  /** Erreurs de saisie, affichées sous chaque champ. Le jeton n'est pas consommé. */
  fieldErrors?: InviteFieldErrors;
};

export async function acceptInvitationAction(
  token: string,
  _prev: InviteFormState,
  formData: FormData,
): Promise<InviteFormState> {
  const parsed = ActivationSchema.safeParse({
    password:   String(formData.get("password") ?? ""),
    confirm:    String(formData.get("confirm") ?? ""),
    categories: formData.getAll("categories").map(String),
  });
  if (!parsed.success) {
    const fieldErrors: InviteFieldErrors = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof InviteFieldErrors;
      fieldErrors[key] ??= issue.message;
    }
    return { fieldErrors };
  }

  const { password, categories } = parsed.data;
  const result = await acceptInvitation(token, password, categories);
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
