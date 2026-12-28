"use server";

// Définition facultative d'un mot de passe pour un compte créé depuis une
// plateforme partenaire (spec §8, « Mot de passe »). Le mot de passe n'est
// jamais journalisé ; l'écriture est conditionnée à `password: null` pour
// ne jamais écraser un mot de passe défini entre-temps.
//
// Session ouverte par le ticket d'une plateforme : elle peut être détenue par
// la plateforme elle-même. Un code envoyé à l'adresse du compte est alors
// exigé, vérifié AVANT tout hachage ou écriture.

import bcrypt from "bcryptjs";
import { headers } from "next/headers";
import { z } from "zod";
import { getSessionServer } from "@/lib/getSession";
import { log } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { sendPasswordSetupCode, verifyPasswordSetupCode } from "@/lib/partners/password-setup";

export type SetPasswordResult = { ok: true } | { error: string };
export type SendPasswordCodeResult = { ok: true } | { error: string };

const UNEXPECTED = "Service temporairement indisponible. Réessayez.";

const CODE_MESSAGES: Record<string, string> = {
  invalid_code: "Code incorrect.",
  expired_code: "Code expiré, demandez-en un nouveau.",
  too_many_attempts: "Trop d’essais. Demandez un nouveau code.",
  rate_limited: "Trop de demandes de code, réessayez dans quelques minutes.",
  send_failed: "L’e-mail n’a pas pu être envoyé. Réessayez.",
  not_applicable: "Aucun code n’est nécessaire pour ce compte.",
};

async function clientIp(): Promise<string | null> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || null;
}

// bcrypt ignore les octets au-delà de 72 : on refuse plutôt que de tronquer en silence.
const schema = z
  .object({
    password: z
      .string()
      .min(8, "Le mot de passe doit contenir au moins 8 caractères.")
      .max(72, "Le mot de passe ne doit pas dépasser 72 caractères."),
    confirmPassword: z.string(),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "Les mots de passe ne correspondent pas.",
    path: ["confirmPassword"],
  });

export async function setPasswordAction(formData: FormData): Promise<SetPasswordResult> {
  // Redirige (et lève) pour un vendeur non validé : volontairement hors du try.
  await checkVendorAccess();

  const session = await getSessionServer();
  const userId = session?.user?.id;
  if (!userId) return { error: UNEXPECTED };

  const parsed = schema.safeParse({
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Mot de passe invalide." };
  }

  try {
    if (session.user.authMethod === "partner") {
      const code = formData.get("code");
      if (typeof code !== "string" || code === "") {
        return { error: "Saisissez le code à 6 chiffres reçu par e-mail." };
      }
      const verified = await verifyPasswordSetupCode(userId, code);
      if (!verified.ok) return { error: CODE_MESSAGES[verified.code] ?? UNEXPECTED };
    }

    const hash = await bcrypt.hash(parsed.data.password, 12);
    // Le code (s'il y en a un) est effacé dans la même écriture conditionnelle.
    const { count } = await prisma.user.updateMany({
      where: { id: userId, password: null },
      data: {
        password: hash,
        passwordSetupCodeHash: null,
        passwordSetupCodeExpiresAt: null,
        passwordSetupCodeAttempts: 0,
      },
    });
    if (count === 0) return { error: "Un mot de passe est déjà défini pour ce compte." };
    return { ok: true };
  } catch (err) {
    log.error("mot-de-passe: erreur inattendue", {
      userId,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { error: UNEXPECTED };
  }
}

/** Envoie le code exigé pour définir un mot de passe depuis une session partenaire. */
export async function sendPasswordCodeAction(): Promise<SendPasswordCodeResult> {
  // Redirige (et lève) pour un vendeur non validé : volontairement hors du try.
  await checkVendorAccess();

  const session = await getSessionServer();
  const userId = session?.user?.id;
  if (!userId) return { error: UNEXPECTED };
  if (session.user.authMethod !== "partner") return { error: CODE_MESSAGES.not_applicable };

  try {
    const result = await sendPasswordSetupCode(userId, await clientIp());
    return result.ok ? { ok: true } : { error: CODE_MESSAGES[result.code] ?? UNEXPECTED };
  } catch (err) {
    log.error("mot-de-passe: envoi du code impossible", {
      userId,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { error: UNEXPECTED };
  }
}
