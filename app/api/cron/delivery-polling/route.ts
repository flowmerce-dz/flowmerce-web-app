// app/api/cron/delivery-polling/route.ts
//
// Suivi quotidien des colis des transporteurs sans webhook (Yalidine, Guepex) :
// relit l'historique de chaque colis non terminé et applique ses nouveaux
// états (lib/delivery/parcel-polling.ts), au rythme des quotas du transporteur.
//
// Déclenché par Vercel Cron (vercel.json), une fois par jour (plan Hobby :
// 100 crons par projet, une exécution par jour au plus, à l'heure près).
// Vérifie aussi les opérations à l'issue inconnue (lib/delivery/operations.ts,
// `reconcileUncertainOperations`) : rattachées si elles existent chez le
// transporteur, sinon passées en FAILED après le délai de grâce.
// Commence par supprimer les refus à la livraison expirés (lib/services/
// refusal-purge.ts) et les données temporaires expirées (lib/services/
// expired-data-purge.ts) : un échec est journalisé et n'empêche pas le suivi des colis.
// Protection : header `Authorization: Bearer <CRON_SECRET>` (envoyé
// automatiquement par Vercel), comparé en temps constant.

import { NextRequest, NextResponse, after } from "next/server";
import { env } from "@/lib/env";
import { log } from "@/lib/logger";
import { pollAllParcels } from "@/lib/delivery/parcel-polling";
import { reconcileUncertainOperations } from "@/lib/delivery/operations";
import { purgeExpiredRefusals } from "@/lib/services/refusal-purge";
import { purgeExpiredData } from "@/lib/services/expired-data-purge";
import { safeEqual } from "@/lib/telegram/crypto";
import {
  notifyOperationCompleted,
  notifyOperationCreated,
  notifyOperationFailed,
} from "@/lib/services/logistics-notification";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!env.CRON_SECRET || !safeEqual(auth ?? "", `Bearer ${env.CRON_SECRET}`)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // null : la suppression a échoué, elle sera refaite demain.
  const expiredRefusals = await purgeExpiredRefusals().catch((err: unknown) => {
    // Nom de l'erreur seulement : son message peut citer la requête.
    log.error("refusals.purge_error", { err: err instanceof Error ? err.name : "unknown" });
    return null;
  });
  // Ne lève jamais : une table en échec vaut null dans le bilan.
  const expiredData = await purgeExpiredData();

  try {
    // Issues inconnues d'abord : une opération rattachée est suivie ensuite.
    const reconciled = await reconcileUncertainOperations();
    for (const operationId of reconciled.attached) after(() => notifyOperationCreated(operationId));

    const summary = await pollAllParcels();
    for (const t of summary.transitions) {
      if (t.to === "COMPLETED") after(() => notifyOperationCompleted(t.operationId, t.type));
      if (t.to === "FAILED")    after(() => notifyOperationFailed(t.operationId));
    }
    return NextResponse.json({
      polled:      summary.polled,
      newEvents:   summary.newEvents,
      returnParcelsFound: summary.returnParcelsFound,
      errors:      summary.errors,
      transitions: summary.transitions.length,
      expiredRefusals,
      expiredData,
      uncertain:   { checked: reconciled.checked, attached: reconciled.attached.length, failed: reconciled.failed },
    });
  } catch (err) {
    log.error("delivery.daily_poll_error", { err: err instanceof Error ? err.name : "unknown" });
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
