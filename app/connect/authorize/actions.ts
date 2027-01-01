"use server";

// Actions de la page de consentement /connect/authorize (spec §7.B).
// Elles ne redirigent jamais côté serveur : l'URL du partenaire est renvoyée
// et le client navigue (window.location.assign). Les erreurs inattendues du
// service sont attrapées ici ; le journal ne reçoit ni jeton ni code.

import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { log } from "@/lib/logger";
import { authorizeConnectRequest, denyConnectRequest } from "@/lib/partners/authorization";
import { sendEmailCode, verifyEmailCode } from "@/lib/partners/email-code";

export type RedirectResult = { redirectTo: string } | { error: string };
export type StepResult = { ok: true } | { error: string };

const UNEXPECTED = "Service temporairement indisponible. Réessayez.";

const MESSAGES: Record<string, string> = {
  invalid_request: "Cette demande n’est plus valide.",
  identity_required: "Confirmez votre identité avant d’autoriser.",
  admin_account: "Un compte administrateur ne peut pas être lié à une plateforme.",
  external_vendor_already_linked:
    "Ce compte vendeur de la plateforme est déjà lié à une autre boutique Flowmerce.",
  vendor_already_linked:
    "Votre compte Flowmerce est déjà relié à une autre boutique de cette plateforme. Déconnectez-la d’abord depuis l’application Flowmerce de cette autre boutique, ou dans Flowmerce, page « Applications ». Puis réessayez.",
  terms_required:
    "Lisez et acceptez les conditions d’utilisation pour autoriser. Si la case n’est pas affichée, rechargez la page.",
  rate_limited: "Trop de tentatives, réessayez dans quelques minutes.",
  invalid_code: "Code incorrect.",
  expired_code: "Code expiré, demandez-en un nouveau.",
  too_many_attempts: "Trop d’essais. Demandez un nouveau code plus tard.",
  not_applicable: "Le code par email n’est pas disponible pour ce compte.",
  send_failed: "L’email n’a pas pu être envoyé. Réessayez.",
};

const DENY_FAILED = "Impossible de traiter le refus pour le moment. Réessayez.";

function messageFor(code: string): string {
  return MESSAGES[code] ?? UNEXPECTED;
}

async function clientIp(): Promise<string | null> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || null;
}

function fail(action: string, err: unknown): { error: string } {
  // Identifiants seulement : jamais le jeton, le code ni le message d'erreur brut.
  log.error("connect/authorize: erreur inattendue", {
    action,
    error: err instanceof Error ? err.name : "unknown",
  });
  return { error: UNEXPECTED };
}

/** `acceptedTerms` : valeur de la case des conditions, `null` si elle est décochée ou absente. */
export async function authorizeAction(token: string, acceptedTerms: string | null = null): Promise<RedirectResult> {
  try {
    const session = await auth();
    const result = await authorizeConnectRequest(token, session, await clientIp(), acceptedTerms);
    return result.ok ? { redirectTo: result.redirectTo } : { error: messageFor(result.code) };
  } catch (err) {
    return fail("authorize", err);
  }
}

export async function denyAction(token: string): Promise<RedirectResult> {
  try {
    const session = await auth();
    const result = await denyConnectRequest(token, await clientIp(), session);
    return result.ok ? { redirectTo: result.redirectTo } : { error: DENY_FAILED };
  } catch (err) {
    return fail("deny", err);
  }
}

export async function sendCodeAction(token: string): Promise<StepResult> {
  try {
    const result = await sendEmailCode(token, await clientIp());
    return result.ok ? { ok: true } : { error: messageFor(result.code) };
  } catch (err) {
    return fail("send-code", err);
  }
}

export async function verifyCodeAction(token: string, code: string): Promise<StepResult> {
  try {
    const result = await verifyEmailCode(token, code, await clientIp());
    return result.ok ? { ok: true } : { error: messageFor(result.code) };
  } catch (err) {
    return fail("verify-code", err);
  }
}
