// app/api/cron/delivery-polling/route.ts
//
// Suivi quotidien des colis des transporteurs sans webhook (Yalidine, Guepex) :
// relit l'historique de chaque colis non terminé et applique ses nouveaux
// états (lib/delivery/parcel-polling.ts), au rythme des quotas du transporteur.
//
// Déclenché par Vercel Cron (vercel.json), une fois par jour (plan Hobby :
// 100 crons par projet, une exécution par jour au plus, à l'heure près).
// Protection : header `Authorization: Bearer <CRON_SECRET>` (envoyé
// automatiquement par Vercel).

import { NextRequest, NextResponse, after } from "next/server";
import { env } from "@/lib/env";
import { log } from "@/lib/logger";
import { pollAllParcels } from "@/lib/delivery/parcel-polling";
import { notifyOperationCompleted, notifyOperationFailed } from "@/lib/services/logistics-notification";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!env.CRON_SECRET || auth !== `Bearer ${env.CRON_SECRET}`) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  try {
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
    });
  } catch (err) {
    log.error("delivery.daily_poll_error", { err: err instanceof Error ? err.name : "unknown" });
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
