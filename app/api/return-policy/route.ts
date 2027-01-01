// src/app/api/return-policy/route.ts
import { getSessionFromRequest } from "@/lib/getSession";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { log } from "@/lib/logger";
import { z } from "zod";
import type { VendorCategory } from "@/lib/constants";
import { categoryLabel, vendorCategoryList } from "@/lib/vendor-categories";
import { termsRequiredResponse } from "@/lib/terms-guard";

const ReturnPolicySchema = z.object({
  allowRefusalOnDelivery: z.boolean().optional(),
  maxClaimDays:           z.number().int().min(1).max(365).optional(),
  acceptedTypes:          z.array(z.enum(["EXCHANGE", "REFUND", "REPAIR"])).optional(),
  validationMode:         z.enum(["MANUAL", "AI_AUTO"]).optional(),
  fraudScoreThreshold:    z.number().int().min(0).max(100).optional(),
  fraudReturnThreshold:   z.number().int().min(1).max(100).optional(),
  // Règles par catégorie. Absentes : la valeur en base est conservée.
  exchangeOnlyCategories:  z.array(z.string()).max(50).optional(),
  nonRefundableCategories: z.array(z.string()).max(50).optional(),
});

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const termsRequired = await termsRequiredResponse(session.user);
  if (termsRequired) return termsRequired;

  const user = session.user;

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } });
  if (!vendor) return NextResponse.json({ error: "Vendeur introuvable" }, { status: 404 });

  const policy = await prisma.returnPolicy.findUnique({ where: { vendorId: vendor.id } });

  // Retourner aussi les catégories du vendeur (choisies à l'inscription)
  return NextResponse.json({
    policy,
    vendorCategories: vendor.vendorCategories ?? [],
  });
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const termsRequired = await termsRequiredResponse(session.user);
  if (termsRequired) return termsRequired;

  const user = session.user;

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } });
  if (!vendor) return NextResponse.json({ error: "Vendeur introuvable" }, { status: 404 });

  // ADMIN avec un Vendor peut modifier la politique même si le statut n'est pas APPROVED
  if (vendor.status !== "APPROVED" && user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Compte non approuvé" }, { status: 403 });
  }

  let body: unknown;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "Body JSON invalide" }, { status: 400 }); }

  const parsed = ReturnPolicySchema.safeParse(body);
  if (!parsed.success) {
    log.error("return_policy.validation_error", { issues: parsed.error.flatten() });
    return NextResponse.json({ error: "Données invalides" }, { status: 400 });
  }

  const {
    allowRefusalOnDelivery, maxClaimDays, acceptedTypes, validationMode,
    fraudScoreThreshold, fraudReturnThreshold,
    exchangeOnlyCategories, nonRefundableCategories,
  } = parsed.data;

  // Règles par catégorie : contrôlées sur l'état qui sera enregistré. Une
  // liste absente du body garde sa valeur en base (jamais effacée en silence).
  const existing = await prisma.returnPolicy.findUnique({
    where:  { vendorId: vendor.id },
    select: { acceptedTypes: true, exchangeOnlyCategories: true, nonRefundableCategories: true },
  });
  const ruleError = checkCategoryRules({
    vendorCategories: vendor.vendorCategories ?? [],
    sent: { exchangeOnlyCategories, nonRefundableCategories },
    final: {
      acceptedTypes:           acceptedTypes           ?? existing?.acceptedTypes           ?? [],
      exchangeOnlyCategories:  exchangeOnlyCategories  ?? existing?.exchangeOnlyCategories  ?? [],
      nonRefundableCategories: nonRefundableCategories ?? existing?.nonRefundableCategories ?? [],
    },
  });
  if (ruleError) return NextResponse.json(ruleError, { status: 400 });

  const policyData = {
    allowRefusalOnDelivery,
    maxClaimDays,
    acceptedTypes,
    validationMode,
    fraudScoreThreshold:  fraudScoreThreshold  ?? 70,
    fraudReturnThreshold: fraudReturnThreshold ?? 4,
    // `undefined` : Prisma laisse la colonne telle quelle.
    exchangeOnlyCategories:  dedupe(exchangeOnlyCategories),
    nonRefundableCategories: dedupe(nonRefundableCategories),
  };

  const policy = await prisma.returnPolicy.upsert({
    where:  { vendorId: vendor.id },
    update: policyData,
    create: { vendorId: vendor.id, ...policyData },
  });

  return NextResponse.json({ policy });
}

function dedupe(list: string[] | undefined): string[] | undefined {
  return list === undefined ? undefined : [...new Set(list)];
}

type RuleError = { error: string; code: string; categories?: string[] };

/**
 * Refuse : une catégorie que le marchand ne vend pas (ou des règles avec moins
 * de deux catégories), une catégorie dans les deux listes, « Échange
 * uniquement » quand l'échange n'est pas accepté.
 */
function checkCategoryRules(input: {
  vendorCategories: string[];
  sent: { exchangeOnlyCategories?: string[]; nonRefundableCategories?: string[] };
  final: { acceptedTypes: string[]; exchangeOnlyCategories: string[]; nonRefundableCategories: string[] };
}): RuleError | null {
  const owned = vendorCategoryList(input.vendorCategories);
  const sent  = [
    ...(input.sent.exchangeOnlyCategories  ?? []),
    ...(input.sent.nonRefundableCategories ?? []),
  ];

  const foreign = [...new Set(sent.filter((c) => !owned.includes(c as VendorCategory)))];
  if (foreign.length > 0) {
    return {
      code:  "CATEGORY_NOT_SOLD",
      error: `Vous ne vendez pas ${foreign.map((c) => `« ${categoryLabel(c)} »`).join(", ")}. Modifiez vos catégories dans votre profil.`,
      categories: foreign,
    };
  }
  if (sent.length > 0 && owned.length < 2) {
    return {
      code:  "CATEGORY_RULES_NEED_TWO_CATEGORIES",
      error: "Les règles par catégorie demandent au moins deux catégories. Avec une seule, la règle générale s'applique.",
    };
  }

  const { acceptedTypes, exchangeOnlyCategories, nonRefundableCategories } = input.final;

  const conflict = exchangeOnlyCategories.filter((c) => nonRefundableCategories.includes(c));
  if (conflict.length > 0) {
    return {
      code:  "CATEGORY_RULE_CONFLICT",
      error: `${conflict.map((c) => `« ${categoryLabel(c)} »`).join(", ")} ne peut pas être à la fois « Échange uniquement » et « Aucun retour ».`,
      categories: conflict,
    };
  }

  // `acceptedTypes` vide = aucune restriction : l'échange est alors accepté.
  const acceptsExchange = acceptedTypes.length === 0 || acceptedTypes.includes("EXCHANGE");
  if (exchangeOnlyCategories.length > 0 && !acceptsExchange) {
    return {
      code:  "EXCHANGE_NOT_ACCEPTED",
      error: "« Échange uniquement » demande que l'échange fasse partie de ce que vous acceptez. Cochez « Échange » ou changez la règle de ces catégories.",
      categories: exchangeOnlyCategories,
    };
  }

  return null;
}
