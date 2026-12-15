"use server";

// Portail de retour sans compte — actions serveur de /r/[slug].
//
// Toute la logique (marchand, limites de tentatives, transporteurs, téléphone,
// livraison, sélection chiffrée, session) est dans lib/services/public-return.
// Ces actions ne font que lire le formulaire et l'IP, et rediriger vers le
// formulaire de retour existant une fois la session créée.

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  lookupPortalParcel,
  startPortalReturn,
  type PortalFieldErrors,
} from "@/lib/services/public-return";

/** `carrier` : société de livraison indiquée, "" pour « Je ne sais pas ». */
export type LookupValues = { trackingNumber: string; phone: string; email: string; carrier: string };

export type LookupState =
  | { status: "idle" }
  | { status: "error"; message: string; fieldErrors?: PortalFieldErrors; values: LookupValues }
  | {
      status: "found";
      /** Sélection chiffrée, renvoyée telle quelle à l'étape 2. */
      selection: string;
      /** Noms des produits du colis, rien d'autre. */
      products: string[];
      values: LookupValues;
    };

export type StartState = { status: "idle" } | { status: "error"; message: string; expired?: boolean };

/** IP appelante, telle que vue derrière le proxy de déploiement (même règle que `clientIp`). */
async function callerIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? "unknown";
}

export async function lookupParcelAction(
  slug: string,
  _prev: LookupState,
  formData: FormData,
): Promise<LookupState> {
  const values: LookupValues = {
    trackingNumber: String(formData.get("trackingNumber") ?? "").slice(0, 100),
    phone:          String(formData.get("phone") ?? "").slice(0, 40),
    email:          String(formData.get("email") ?? "").slice(0, 254),
    // Facultative ; validée par le service contre les transporteurs du marchand.
    carrier:        String(formData.get("carrier") ?? "").slice(0, 40),
  };
  const result = await lookupPortalParcel({ slug, ...values, ip: await callerIp() });
  if (result.ok) {
    return { status: "found", selection: result.selection, products: result.products, values };
  }
  return { status: "error", message: result.message, fieldErrors: result.fieldErrors, values };
}

export async function startReturnAction(
  slug: string,
  _prev: StartState,
  formData: FormData,
): Promise<StartState> {
  const raw = formData.get("productIndex");
  const result = await startPortalReturn({
    slug,
    selection:    String(formData.get("selection") ?? ""),
    productIndex: raw === null || raw === "" ? -1 : Number(raw),
    ip:           await callerIp(),
  });
  if (!result.ok) return { status: "error", message: result.message, expired: result.code === "EXPIRED" };
  // Formulaire de retour existant : motif, résolution, consentement, envoi.
  redirect(`/return/${result.token}`);
}
