// src/app/api/vendors/register/route.ts
//
// Inscription publique : FERMÉE. Les marchands rejoignent la liste d'attente
// (/liste-attente) et un administrateur crée leur compte. La logique de
// création est conservée dans lib/services/vendor-account.ts, réutilisée par
// app/api/admin/accounts. Pour rouvrir l'inscription, passer
// PUBLIC_REGISTRATION_ENABLED à true.
import { NextRequest, NextResponse } from "next/server";
import { log } from "@/lib/logger";
import bcrypt from "bcryptjs";
import { z } from "zod";
import {
  BCRYPT_ROUNDS,
  EmailAlreadyUsedError,
  createVendorAccount,
  vendorAccountSchema,
} from "@/lib/services/vendor-account";
import { vendorCategoriesSchema } from "@/lib/vendor-categories";

const PUBLIC_REGISTRATION_ENABLED = false;

const registerSchema = vendorAccountSchema.extend({
  password: z.string().min(8),
  // Sans administrateur ni invitation, l'inscription publique demande les
  // catégories ici. Inutilisé tant que PUBLIC_REGISTRATION_ENABLED est faux.
  categories: vendorCategoriesSchema,
});

export async function POST(req: NextRequest) {
  if (!PUBLIC_REGISTRATION_ENABLED) {
    return NextResponse.json(
      { error: "Les inscriptions sont fermées. Rejoignez la liste d’attente." },
      { status: 403 },
    );
  }

  try {
    const body = await req.json();
    const data = registerSchema.parse(body);

    const hashedPassword = await bcrypt.hash(data.password, BCRYPT_ROUNDS);
    const user = await createVendorAccount(data, hashedPassword);

    return NextResponse.json({ success: true, userId: user.id }, { status: 201 });
  } catch (error) {
    if (error instanceof EmailAlreadyUsedError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof z.ZodError) {
      log.error("vendors.register_validation_error", { issues: error.errors });
      return NextResponse.json({ error: "Données invalides" }, { status: 400 });
    }
    log.error("vendors.register_error", { err: String(error) });
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
