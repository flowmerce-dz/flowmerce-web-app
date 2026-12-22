// GET /api/integrations/dzbuild/callback — retour de DZBuild : vérifie la
// tentative, échange le code et enregistre les boutiques.
//
// Le cookie de tentative est supprimé dans TOUS les cas. Ni le code, ni le
// state, ni les tokens ne sont journalisés ou repris dans la redirection.

import type { NextRequest, NextResponse } from "next/server";
import { log } from "@/lib/logger";
import { getDzbuildConfig } from "@/lib/dzbuild/config";
import { linkDzbuildStores } from "@/lib/dzbuild/connections";
import { redirectNoAccess, redirectOutcome, requireVendor } from "@/lib/dzbuild/http";
import {
  exchangeCode,
  OAUTH_COOKIE,
  OAUTH_COOKIE_OPTIONS,
  openAttempt,
  sameState,
} from "@/lib/dzbuild/oauth";

export async function GET(req: NextRequest) {
  let res: NextResponse;
  try {
    res = await handleCallback(req);
  } catch (err) {
    log.error("dzbuild.callback_error", { err: err instanceof Error ? err.name : "unknown" });
    res = redirectOutcome("failed");
  }
  res.cookies.set(OAUTH_COOKIE, "", { ...OAUTH_COOKIE_OPTIONS, maxAge: 0 });
  return res;
}

async function handleCallback(req: NextRequest): Promise<NextResponse> {
  const access = await requireVendor();
  if (!access.ok) return redirectNoAccess(access.reason);
  const { vendorId } = access;

  const config = getDzbuildConfig();
  if (!config) return redirectOutcome("unavailable");

  // Refus : rien n'est échangé, le state n'a pas à être vérifié.
  const params = req.nextUrl.searchParams;
  if (params.get("error") === "access_denied") return redirectOutcome("denied");

  const attempt = openAttempt(req.cookies.get(OAUTH_COOKIE)?.value);
  if (!attempt || !sameState(attempt.state, params.get("state"))) {
    log.warn("dzbuild.invalid_state", { vendorId });
    return redirectOutcome("invalid_state");
  }
  if (attempt.vendorId !== vendorId) {
    log.warn("dzbuild.wrong_vendor", { vendorId });
    return redirectOutcome("wrong_vendor");
  }

  const code = params.get("code");
  if (params.has("error") || !code) return redirectOutcome("failed");

  const exchange = await exchangeCode(config, code, attempt.verifier);
  if (!exchange.ok) {
    log.warn("dzbuild.exchange_failed", { vendorId, reason: exchange.reason, status: exchange.status });
    if (exchange.reason === "expired_code" || exchange.reason === "unreachable")
      return redirectOutcome(exchange.reason);
    return redirectOutcome("failed");
  }
  if (exchange.stores.length === 0) return redirectOutcome("no_store");

  const { linked, conflicts, failed } = await linkDzbuildStores(vendorId, exchange.stores, exchange.scopes);
  if (linked === 0) return redirectOutcome(conflicts > 0 ? "already_linked" : "failed");
  if (conflicts > 0) return redirectOutcome("partial");
  return redirectOutcome(failed > 0 ? "partial_error" : "connected");
}
