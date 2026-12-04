"use server";

import { signIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { AuthError } from "next-auth";
import { safeConnectCallback } from "@/lib/partners/callback";

export async function loginAction(
  formData: FormData,
): Promise<{ error?: string; redirectTo?: string }> {
  const email    = String(formData.get("email")    ?? "");
  const password = String(formData.get("password") ?? "");
  // Revalidé ici : la page n'est qu'un relais, seule une demande
  // d'autorisation partenaire est un retour acceptable.
  const rawCallback = formData.get("callbackUrl");
  const callbackUrl = safeConnectCallback(typeof rawCallback === "string" ? rawCallback : null);

  if (!email || !password) {
    return { error: "Email et mot de passe requis" };
  }

  try {
    await signIn("credentials", { email, password, redirect: false });
  } catch (error) {
    if (error instanceof AuthError) {
      return { error: "Email ou mot de passe incorrect" };
    }
    throw error;
  }

  if (callbackUrl) return { redirectTo: callbackUrl };

  // La session vient d'être posée dans un cookie de *réponse* : `auth()` ne la
  // voit pas encore dans cette même action. On relit donc le rôle en base pour
  // choisir la destination — un administrateur atterrit sur le panel admin,
  // pas sur l'espace vendeur.
  const user = await prisma.user.findUnique({
    where: { email },
    select: { role: true },
  });

  return { redirectTo: user?.role === "ADMIN" ? "/admin" : "/dashboard" };
}
