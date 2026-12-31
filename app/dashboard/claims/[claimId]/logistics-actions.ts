"use server";

// Actions de la section « Logistique » (détail d'une réclamation), pour le
// transporteur du colis d'origine.
//
// Le marchand est toujours lu en base à partir de la session ; la réclamation
// est revérifiée côté serveur (appartenance, décision, colis, intégration)
// par lib/delivery/operations.ts. Réservé au marchand : l'admin consulte.
// Aucune réponse ne contient de secret ni de donnée client.

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionServer } from "@/lib/getSession";
import { log } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import {
  confirmManualStep,
  createOperation,
  prepareOperation,
  retryParcelValidation,
  searchCatalog,
  type CatalogResult,
  type PrepareResult,
} from "@/lib/delivery/operations";
import { notifyOperationCompleted, notifyOperationCreated } from "@/lib/services/logistics-notification";

const GENERIC_ERROR = "Une erreur est survenue. Réessayez.";

const TypeSchema = z.enum(["EXCHANGE", "REFUND", "REPAIR_PICKUP", "REPAIR_RESEND"]);
const ClaimIdSchema = z.string().min(1).max(64);

const nullableNumber = z.number().finite().nonnegative().nullable();

const CreateSchema = z.object({
  type:      TypeSchema,
  amount:    z.number().finite(),
  feePayer:  z.enum(["VENDOR", "CUSTOMER"]),
  productId: z.string().min(1).max(128).nullish(),
  quantity:  z.number().int().optional(),
  catalogProduct: z
    .object({
      productId: z.string().min(1).max(128),
      name:      z.string().max(300).nullable(),
      sku:       z.string().max(128).nullable(),
      price:     nullableNumber,
      length:    nullableNumber,
      width:     nullableNumber,
      height:    nullableNumber,
      weight:    nullableNumber,
    })
    .nullish(),
  // Destinataire saisi, quand le transporteur le demande (bornes revérifiées
  // par lib/delivery/operations.ts).
  recipient: z
    .object({
      firstName: z.string().max(100),
      lastName:  z.string().max(100),
      phone:     z.string().max(20),
      address:   z.string().max(255).optional(),
    })
    .nullish(),
  // Mode de livraison choisi, quand le transporteur le propose.
  deliveryMode: z.enum(["HOME", "STOP_DESK"]).nullish(),
  // Bureau choisi en stop desk (code du transporteur, revérifié par son adaptateur).
  stationCode: z.string().max(64).nullish(),
  // Commune choisie (nom chez le transporteur, revérifié par son adaptateur).
  commune: z.string().max(255).nullish(),
});

export type CreateLogisticsInput = z.input<typeof CreateSchema>;
export type LogisticsActionResult = { ok: true } | { ok: false; error: string };

async function currentVendor(): Promise<{ vendorId: string; userId: string } | null> {
  await checkVendorAccess();
  const session = await getSessionServer();
  if (!session?.user?.id || session.user.role === "ADMIN") return null;
  const vendor = await prisma.vendor.findUnique({ where: { userId: session.user.id }, select: { id: true } });
  return vendor ? { vendorId: vendor.id, userId: session.user.id } : null;
}

function rethrowRedirect(err: unknown) {
  if (err instanceof Error && "digest" in err) throw err;
}

export async function prepareLogisticsAction(claimId: string, type: string): Promise<PrepareResult> {
  const id = ClaimIdSchema.safeParse(claimId);
  const t  = TypeSchema.safeParse(type);
  if (!id.success || !t.success) return { ok: false, error: GENERIC_ERROR };
  try {
    const me = await currentVendor();
    if (!me) return { ok: false, error: GENERIC_ERROR };
    return await prepareOperation(me.vendorId, id.data, t.data);
  } catch (err) {
    rethrowRedirect(err);
    log.error("delivery.prepare_action_error", { err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
}

export async function searchCatalogAction(claimId: string, keyword: string): Promise<CatalogResult> {
  const id = ClaimIdSchema.safeParse(claimId);
  if (!id.success || typeof keyword !== "string") return { ok: false, error: GENERIC_ERROR };
  try {
    const me = await currentVendor();
    if (!me) return { ok: false, error: GENERIC_ERROR };
    return await searchCatalog(me.vendorId, id.data, keyword);
  } catch (err) {
    rethrowRedirect(err);
    log.error("delivery.catalog_action_error", { err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
}

export async function createLogisticsAction(claimId: string, input: CreateLogisticsInput): Promise<LogisticsActionResult> {
  const id     = ClaimIdSchema.safeParse(claimId);
  const parsed = CreateSchema.safeParse(input);
  if (!id.success || !parsed.success) return { ok: false, error: "Formulaire invalide." };
  try {
    const me = await currentVendor();
    if (!me) return { ok: false, error: GENERIC_ERROR };

    const res = await createOperation({
      vendorId:       me.vendorId,
      userId:         me.userId,
      claimId:        id.data,
      type:           parsed.data.type,
      amount:         parsed.data.amount,
      feePayer:       parsed.data.feePayer,
      productId:      parsed.data.productId ?? null,
      quantity:       parsed.data.quantity,
      catalogProduct: parsed.data.catalogProduct ?? null,
      recipient:      parsed.data.recipient ?? null,
      deliveryMode:   parsed.data.deliveryMode ?? null,
      stationCode:    parsed.data.stationCode ?? null,
      commune:        parsed.data.commune ?? null,
    });
    revalidatePath(`/dashboard/claims/${id.data}`);
    if (!res.ok) return { ok: false, error: res.error };

    // Étape manuelle « à faire » : rien n'est encore arrivé côté client, sauf
    // si le client a lui-même quelque chose à faire (`notifyCustomer` : il
    // envoie le produit à réparer, ex. MDM).
    const operationId = res.operationId;
    if (!res.manual || res.notifyCustomer) after(() => notifyOperationCreated(operationId));
    return { ok: true };
  } catch (err) {
    rethrowRedirect(err);
    log.error("delivery.create_action_error", { err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
}

const OperationIdSchema = z.string().min(1).max(64);

/** Le marchand confirme une étape manuelle (« Remboursement effectué », « Produit reçu »). */
export async function confirmManualStepAction(claimId: string, operationId: string): Promise<LogisticsActionResult> {
  const id = ClaimIdSchema.safeParse(claimId);
  const op = OperationIdSchema.safeParse(operationId);
  if (!id.success || !op.success) return { ok: false, error: GENERIC_ERROR };
  try {
    const me = await currentVendor();
    if (!me) return { ok: false, error: GENERIC_ERROR };

    const res = await confirmManualStep({ vendorId: me.vendorId, userId: me.userId, claimId: id.data, operationId: op.data });
    revalidatePath(`/dashboard/claims/${id.data}`);
    if (!res.ok) return { ok: false, error: res.error };

    const { operationId: confirmedId, type } = res;
    after(() => notifyOperationCompleted(confirmedId, type));
    return { ok: true };
  } catch (err) {
    rethrowRedirect(err);
    log.error("delivery.confirm_manual_action_error", { err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
}

/** Le marchand relance la validation d'un colis créé mais pas encore validé (NOEST). */
export async function retryValidationAction(claimId: string, operationId: string): Promise<LogisticsActionResult> {
  const id = ClaimIdSchema.safeParse(claimId);
  const op = OperationIdSchema.safeParse(operationId);
  if (!id.success || !op.success) return { ok: false, error: GENERIC_ERROR };
  try {
    const me = await currentVendor();
    if (!me) return { ok: false, error: GENERIC_ERROR };
    const res = await retryParcelValidation({ vendorId: me.vendorId, claimId: id.data, operationId: op.data });
    revalidatePath(`/dashboard/claims/${id.data}`);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  } catch (err) {
    rethrowRedirect(err);
    log.error("delivery.retry_validation_action_error", { err: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: GENERIC_ERROR };
  }
}
