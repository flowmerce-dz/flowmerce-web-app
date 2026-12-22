// Lien de réclamation dans le menu d'une boutique DZBuild du marchand connecté.
//   POST   : l'ajoute ;
//   DELETE : le retire.

import { NextResponse } from "next/server";
import { log } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireVendorJson } from "@/lib/dzbuild/http";
import { addMenuLink, removeMenuLink, type MenuLinkError, type MenuLinkResult } from "@/lib/dzbuild/menu-link";

type Ctx = { params: Promise<{ connectionId: string }> };

const MAX_CHANGES = 30;
const WINDOW_MS = 15 * 60_000;

const STATUS: Partial<Record<MenuLinkError, number>> = {
  not_found: 404,
  rate_limited: 429,
  forbidden: 502,
  rejected: 502,
  unavailable: 502,
};

async function handle(
  { params }: Ctx,
  action: (vendorId: string, connectionId: string) => Promise<MenuLinkResult>,
) {
  try {
    const access = await requireVendorJson();
    if (!access.ok) return access.response;
    if (!(await checkRateLimit(`dzbuild-menu:${access.vendorId}`, MAX_CHANGES, WINDOW_MS)))
      return NextResponse.json({ error: "Trop de modifications. Réessayez dans 15 minutes." }, { status: 429 });

    const res = await action(access.vendorId, (await params).connectionId);
    if (!res.ok) return NextResponse.json({ error: res.message, code: res.code }, { status: STATUS[res.code] ?? 409 });
    return NextResponse.json({ success: true });
  } catch (err) {
    log.error("dzbuild.menu_link_error", { err: err instanceof Error ? err.name : "unknown" });
    return NextResponse.json({ error: "Une erreur est survenue. Réessayez." }, { status: 500 });
  }
}

export const POST = (_req: Request, ctx: Ctx) => handle(ctx, addMenuLink);
export const DELETE = (_req: Request, ctx: Ctx) => handle(ctx, removeMenuLink);
