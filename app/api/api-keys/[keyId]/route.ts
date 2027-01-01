import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { isPartnerAccount } from "@/lib/vendor-integration";
import { termsRequiredResponse } from "@/lib/terms-guard";

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ keyId: string }> }
) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const termsRequired = await termsRequiredResponse(session.user);
  if (termsRequired) return termsRequired;

  const user = session.user;
  const { keyId } = await params;

  // Compte créé par une plateforme partenaire : pas de clés API (lib/vendor-integration.ts).
  if (await isPartnerAccount(user.id)) {
    return NextResponse.json(
      { error: "Ce compte est relié à une plateforme partenaire : il n’utilise pas de clés API.", code: "partner_account" },
      { status: 403 }
    );
  }

  // Session ouverte par le ticket d'une plateforme (peut-être détenue par
  // elle) : la gestion des clés exige une connexion directe par mot de passe.
  if (user.authMethod === "partner") {
    return NextResponse.json(
      { error: "Connectez-vous avec votre mot de passe pour gérer vos clés API.", code: "password_login_required" },
      { status: 403 }
    );
  }

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } });
  if (!vendor) return NextResponse.json({ error: "Vendeur introuvable" }, { status: 404 });

  // Mot de passe lu en base, jamais dans la session : un compte ouvert par une
  // plateforme partenaire peut ne pas en avoir.
  const owner = await prisma.user.findUnique({
    where: { id: user.id },
    select: { password: true },
  });
  if (!owner?.password) {
    return NextResponse.json(
      { error: "Définissez un mot de passe pour gérer vos clés API.", code: "password_required" },
      { status: 403 }
    );
  }

  const key = await prisma.apiKey.findFirst({
    where: { id: keyId, vendorId: vendor.id },
  });

  if (!key) return NextResponse.json({ error: "Clé introuvable" }, { status: 404 });

  // Une clé posée par une plateforme se retire en déconnectant la plateforme.
  if (key.partnerAppId !== null) {
    return NextResponse.json(
      {
        error: "Cette clé est gérée par une plateforme partenaire. Déconnectez-la depuis « Applications ».",
        code: "partner_key",
      },
      { status: 409 }
    );
  }

  await prisma.apiKey.update({
    where: { id: keyId },
    data: { isActive: false },
  });

  return NextResponse.json({ success: true });
}