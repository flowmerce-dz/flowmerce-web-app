// app/api/cron/telegram-daily-summary/route.ts
//
// Résumé du matin des vendeurs sur Telegram (lib/telegram/daily-summary.ts).
// Déclenché par Vercel Cron (vercel.json) à 8 h UTC, soit 9 h à Alger.
// Protection : en-tête `Authorization: Bearer <CRON_SECRET>`, comme
// /api/cron/retry-ml. Relancer la tâche le même jour n'envoie rien de plus.

import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { log } from "@/lib/logger";
import { safeEqual } from "@/lib/telegram/crypto";
import { sendDailySummaries } from "@/lib/telegram/daily-summary";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (!safeEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  try {
    const report = await sendDailySummaries();
    return NextResponse.json({ ok: true, ...report });
  } catch (err) {
    log.error("cron.telegram_daily_summary_error", { err: err instanceof Error ? err.name : "unknown" });
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
