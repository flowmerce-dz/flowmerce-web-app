// app/api/admin/claims/export/route.ts
//
// Export global vers le dataset ML (FastAPI /save_claim).
// Récupère les claims jamais exportées (exportedToML=false) dont le client a
// accepté l'entraînement, les envoie une à une par `sendClaimForTraining` (qui
// relit l'accord et marque chaque succès comme exporté), continue en cas
// d'échec, et streame la progression au client.
//
// Réponse : stream NDJSON ({type:'progress'|'done', ...}).
// Le secret X-Internal-Key reste côté serveur (lib/services/ml).

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendClaimForTraining, TRAINING_ELIGIBLE_WHERE } from "@/lib/services/training-export";
import { log } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const encoder = new TextEncoder();

function enqueue(controller: ReadableStreamDefaultController<Uint8Array>, line: object) {
  controller.enqueue(encoder.encode(JSON.stringify(line) + "\n"));
}

export async function POST() {
  const session = await auth();
  if (!session)
    return new Response(JSON.stringify({ error: "Non autorisé" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });

  const user = session.user;
  if (user?.role !== "ADMIN")
    return new Response(JSON.stringify({ error: "Accès refusé" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });

  // Accord d'entraînement du client, et résolution dont l'origine n'est pas le
  // modèle (C-04) : une auto-approbation AI_AUTO ou un auto-rejet sur `Reject`
  // porte sa prédiction, la réexporter rendait le réentraînement auto-confirmant.
  // Une réclamation acceptée mais pas encore tranchée reste `exportedToML: false`
  // et deviendra exportable dès qu'un vendeur ou un admin aura décidé.
  const claims = await prisma.claim.findMany({
    where:   { exportedToML: false, ...TRAINING_ELIGIBLE_WHERE },
    select:  { id: true },
    orderBy: { createdAt: "asc" },
  });

  // Compteur d'information : combien de réclamations attendent une décision
  // humaine avant de pouvoir servir de vérité terrain.
  const awaitingGroundTruth = await prisma.claim.count({
    where: {
      exportedToML: false,
      dataTrainingConsentAt: { not: null },
      OR: [
        { resolutionSource: null },
        { resolutionSource: "MODEL" },
      ],
    },
  });

  const total = claims.length;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let exported = 0;
      let failed = 0;
      let ignored = 0;
      let processed = 0;

      enqueue(controller, {
        type: "progress", processed, total, exported, failed, ignored,
        awaitingGroundTruth,
      });

      for (const { id: claimId } of claims) {
        try {
          const result = await sendClaimForTraining(claimId);

          if (result.status === "exported") {
            exported++;
          } else if (result.status === "refused") {
            // "Ignorées" : sans mlInput, ou devenue inéligible depuis la lecture.
            ignored++;
          } else {
            failed++;
            log.warn("admin.export_claim_failed", {
              claimId,
              error:  result.error,
              status: result.httpStatus,
            });
          }
        } catch (err) {
          failed++;
          log.error("admin.export_claim_error", { claimId, err: String(err) });
        }

        processed++;
        enqueue(controller, { type: "progress", processed, total, exported, failed, ignored });
      }

      enqueue(controller, {
        type: "done", exported, failed, ignored, total,
        awaitingGroundTruth,
      });
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache",
    },
  });
}
