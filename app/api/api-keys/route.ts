import { getSessionFromRequest } from "@/lib/getSession";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { generateApiKey, hashApiKey, apiKeyPrefix } from "@/lib/utils";
import { log } from "@/lib/logger";
import { isPartnerAccount } from "@/lib/vendor-integration";
import { z } from "zod";
import { termsRequiredResponse } from "@/lib/terms-guard";

const CreateApiKeySchema = z.object({
  name: z.string().min(1, "Nom requis").max(50).trim(),
});

/**
 * Un compte ouvert par une plateforme partenaire peut n'avoir aucun mot de
 * passe : il ne gère pas les clés manuelles. Lu en base, jamais dans la session.
 */
async function userHasPassword(userId: string): Promise<boolean> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { password: true },
  });
  return !!row?.password;
}

/**
 * Session ouverte par le ticket d'une plateforme : elle peut être détenue par
 * la plateforme elle-même (elle reçoit l'URL du ticket). Les clés manuelles se
 * gèrent seulement après une connexion directe par mot de passe.
 */
function isPartnerSession(user: { authMethod?: string }): boolean {
  return user.authMethod === "partner";
}

function passwordLoginRequiredResponse() {
  return NextResponse.json(
    { error: "Connectez-vous avec votre mot de passe pour gérer vos clés API.", code: "password_login_required" },
    { status: 403 }
  );
}

function passwordRequiredResponse() {
  return NextResponse.json(
    { error: "Définissez un mot de passe pour gérer vos clés API.", code: "password_required" },
    { status: 403 }
  );
}

/** Compte créé par une plateforme partenaire : pas de clés API (lib/vendor-integration.ts). */
function partnerAccountResponse() {
  return NextResponse.json(
    { error: "Ce compte est relié à une plateforme partenaire : il n’utilise pas de clés API.", code: "partner_account" },
    { status: 403 }
  );
}

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const termsRequired = await termsRequiredResponse(session.user);
  if (termsRequired) return termsRequired;

  const user = session.user;
  if (await isPartnerAccount(user.id)) return partnerAccountResponse();

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } });
  if (!vendor) return NextResponse.json({ error: "Vendeur introuvable" }, { status: 404 });

  // Clés manuelles seulement : celles d'une plateforme partenaire se gèrent dans « Applications ».
  const rows = await prisma.apiKey.findMany({
    where:   { vendorId: vendor.id, isActive: true, partnerAppId: null },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, name: true, keyPrefix: true,
      isActive: true, lastUsedAt: true, createdAt: true,
    },
  });

  // On ne ressert jamais le raw key. Le champ `key` exposé est un masque.
  const keys = rows.map(k => ({
    ...k,
    key: k.keyPrefix ? `${k.keyPrefix}…` : "••••••••",
  }));

  const hasPassword = await userHasPassword(user.id);
  const canManageKeys = hasPassword && !isPartnerSession(user);

  return NextResponse.json({ keys, canManageKeys, hasPassword });
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const termsRequired = await termsRequiredResponse(session.user);
  if (termsRequired) return termsRequired;

  const user = session.user;
  if (await isPartnerAccount(user.id)) return partnerAccountResponse();
  if (isPartnerSession(user)) return passwordLoginRequiredResponse();

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } });
  if (!vendor) return NextResponse.json({ error: "Vendeur introuvable" }, { status: 404 });

  // ADMIN avec un Vendor peut créer des clés même si le statut n'est pas APPROVED
  if (vendor.status !== "APPROVED" && user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Compte non approuvé" }, { status: 403 });
  }

  if (!(await userHasPassword(user.id))) return passwordRequiredResponse();

  const parsed = CreateApiKeySchema.safeParse(await req.json());
  if (!parsed.success) {
    log.error("api_keys.validation_error", { issues: parsed.error.flatten() });
    return NextResponse.json({ error: "Données invalides" }, { status: 400 });
  }

  const { name } = parsed.data;

  const count = await prisma.apiKey.count({
    where: { vendorId: vendor.id, isActive: true, partnerAppId: null },
  });

  if (count >= 5) {
    return NextResponse.json(
      { error: "Maximum 5 clés API actives" },
      { status: 400 }
    );
  }

  const duplicate = await prisma.apiKey.findFirst({
    where: { vendorId: vendor.id, isActive: true, partnerAppId: null, name: { equals: name.trim(), mode: "insensitive" } },
  });
  if (duplicate) {
    return NextResponse.json(
      { error: "Une clé avec ce nom existe déjà" },
      { status: 409 }
    );
  }

  const rawKey = generateApiKey();
  const created = await prisma.apiKey.create({
    data: {
      vendorId:  vendor.id,
      name:      name.trim(),
      key:       hashApiKey(rawKey),
      keyPrefix: apiKeyPrefix(rawKey),
    },
    select: {
      id: true, name: true, keyPrefix: true,
      isActive: true, lastUsedAt: true, createdAt: true,
    },
  });

  // Raw key retourné UNE seule fois (à la création).
  // Aucune autre route ne pourra plus le restituer.
  return NextResponse.json(
    { key: { ...created, key: rawKey }, oneTimeReveal: true },
    { status: 201 }
  );
}