// app/api/admin/claims/save-claim/route.ts
//
// Envoi d'UNE réclamation vers le jeu de données d'entraînement.
// Body : { "claimId": "…" } et rien d'autre. Les données envoyées sont relues en
// base par `sendClaimForTraining`, qui vérifie l'accord du client : un admin ne
// peut ni le contourner ni envoyer des données de son choix.

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { sendClaimForTraining } from "@/lib/services/training-export";
import { log } from "@/lib/logger";

export const dynamic = "force-dynamic";

const bodySchema = z.strictObject({ claimId: z.string().trim().min(1).max(100) });

const REFUSALS = {
  CLAIM_NOT_FOUND:     { status: 404, error: "Réclamation introuvable." },
  NO_TRAINING_CONSENT: { status: 422, error: "Le client n'a pas accepté que sa réclamation serve à l'entraînement." },
  NO_GROUND_TRUTH:     { status: 422, error: "Aucune décision humaine ou de politique : réclamation non exportable." },
  NO_ML_DATA:          { status: 422, error: "Aucune donnée ML enregistrée pour cette réclamation." },
} as const;

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session)
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  if (session.user?.role !== "ADMIN")
    return NextResponse.json({ error: "Accès refusé" }, { status: 403 });

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Body JSON invalide" }, { status: 400 });
  }

  const body = bodySchema.safeParse(payload);
  if (!body.success)
    return NextResponse.json(
      { error: "Body invalide : seul { claimId } est accepté." },
      { status: 422 },
    );

  const { claimId } = body.data;
  const result = await sendClaimForTraining(claimId);

  if (result.status === "refused") {
    const { status, error } = REFUSALS[result.reason];
    return NextResponse.json({ error, code: result.reason }, { status });
  }

  if (result.status === "failed") {
    log.error("admin.save_claim_failed", {
      claimId,
      error:    result.error,
      timedOut: result.timedOut,
      status:   result.httpStatus,
    });

    if (result.timedOut) {
      return NextResponse.json(
        { error: "Le serveur ML n'a pas répondu dans les délais.", mlServerDown: true },
        { status: 504 },
      );
    }

    return NextResponse.json(
      {
        error: "Le serveur ML a rejeté la réclamation.",
        mlServerDown: result.httpStatus === undefined,
        detail: result.error,
      },
      { status: result.httpStatus ?? 502 },
    );
  }

  return NextResponse.json({ success: true, message: result.message, claimId }, { status: 201 });
}
