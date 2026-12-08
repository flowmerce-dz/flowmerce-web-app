"use server";

// Actions de l'espace partenaire. Le cookie de session est httpOnly,
// SameSite=Strict et limité à /espace-partenaire ; il n'est lu que par
// readPortalSession (lib/partners/portal.ts).

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { log } from "@/lib/logger";
import {
  PORTAL_COOKIE,
  PORTAL_COOKIE_PATH,
  SESSION_TTL_MS,
  activateAccount,
  endPortalSession,
  generateSecretWithCode,
  loginPartner,
  readPortalSession,
  sendSecretCode,
} from "@/lib/partners/portal";

async function clientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || null;
}

async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(PORTAL_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: PORTAL_COOKIE_PATH,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

async function currentSession() {
  return readPortalSession((await cookies()).get(PORTAL_COOKIE)?.value);
}

export type FormResult = { error?: string } | null;

const LOGIN_ERRORS = {
  invalid: "E-mail ou mot de passe incorrect.",
  rate_limited: "Trop de tentatives. Réessayez dans 15 minutes.",
} as const;

export async function loginAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const email = String(fd.get("email") ?? "");
  const password = String(fd.get("password") ?? "");
  try {
    const r = await loginPartner(email, password, await clientIp());
    if (!r.ok) return { error: LOGIN_ERRORS[r.code] };
    await setSessionCookie(r.sessionToken);
  } catch (err) {
    log.error("partner_portal.login_error", { err: err instanceof Error ? err.name : "unknown" });
    return { error: "Connexion impossible pour le moment. Réessayez." };
  }
  redirect("/espace-partenaire");
}

const ACTIVATE_ERRORS = {
  invalid_link: "Ce lien n’est plus valable (déjà utilisé ou expiré). Demandez une nouvelle invitation à Flowmerce.",
  weak_password: "Le mot de passe doit contenir au moins 12 caractères.",
  rate_limited: "Trop de tentatives. Réessayez dans 15 minutes.",
} as const;

export async function activateAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const token = String(fd.get("token") ?? "");
  const password = String(fd.get("password") ?? "");
  const confirm = String(fd.get("confirm") ?? "");
  if (password !== confirm) return { error: "Les deux mots de passe ne correspondent pas." };
  try {
    const r = await activateAccount(token, password, await clientIp());
    if (!r.ok) return { error: ACTIVATE_ERRORS[r.code] };
    await setSessionCookie(r.sessionToken);
  } catch (err) {
    log.error("partner_portal.activate_error", { err: err instanceof Error ? err.name : "unknown" });
    return { error: "Activation impossible pour le moment. Réessayez." };
  }
  redirect("/espace-partenaire");
}

export async function logoutAction(): Promise<void> {
  const jar = await cookies();
  try {
    await endPortalSession(jar.get(PORTAL_COOKIE)?.value);
  } catch (err) {
    log.error("partner_portal.logout_error", { err: err instanceof Error ? err.name : "unknown" });
  }
  jar.delete({ name: PORTAL_COOKIE, path: PORTAL_COOKIE_PATH });
  redirect("/espace-partenaire/connexion");
}

export type SecretStepResult =
  | { step: "code_sent" }
  | { step: "done"; clientId: string; clientSecret: string }
  | { error: string; expired?: boolean };

const CODE_ERRORS = {
  suspended: "Votre plateforme est suspendue : contactez Flowmerce.",
  rate_limited: "Trop de codes demandés. Réessayez dans 15 minutes.",
  send_failed: "L’e-mail n’a pas pu être envoyé. Réessayez.",
  invalid_code: "Code incorrect.",
  expired: "Code expiré : demandez-en un nouveau.",
  too_many_attempts: "Trop d’essais : demandez un nouveau code.",
} as const;

/** Étape 1 : code de confirmation envoyé à l'e-mail du compte. */
export async function requestSecretCodeAction(): Promise<SecretStepResult> {
  const session = await currentSession();
  if (!session) return { error: "Session expirée : reconnectez-vous.", expired: true };
  try {
    const r = await sendSecretCode(session);
    return r.ok ? { step: "code_sent" } : { error: CODE_ERRORS[r.code] };
  } catch (err) {
    log.error("partner_portal.secret_code_error", { err: err instanceof Error ? err.name : "unknown" });
    return { error: CODE_ERRORS.send_failed };
  }
}

/** Étape 2 : code vérifié → nouveau secret, renvoyé une seule fois (état client). */
export async function generateSecretAction(code: string): Promise<SecretStepResult> {
  const session = await currentSession();
  if (!session) return { error: "Session expirée : reconnectez-vous.", expired: true };
  try {
    const r = await generateSecretWithCode(session, String(code ?? "").slice(0, 20));
    return r.ok ? { step: "done", clientId: r.clientId, clientSecret: r.clientSecret } : { error: CODE_ERRORS[r.code] };
  } catch (err) {
    log.error("partner_portal.generate_secret_error", { err: err instanceof Error ? err.name : "unknown" });
    return { error: "Génération impossible pour le moment. Réessayez." };
  }
}
