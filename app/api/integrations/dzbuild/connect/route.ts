// GET /api/integrations/dzbuild/connect — lance la connexion d'une boutique
// DZBuild : cookie de tentative chiffré, puis redirection vers DZBuild.

import { checkRateLimit } from "@/lib/rate-limit";
import { getDzbuildConfig } from "@/lib/dzbuild/config";
import { redirectNoAccess, redirectOutcome, redirectTo, requireVendor } from "@/lib/dzbuild/http";
import {
  authorizeUrl,
  createAttempt,
  OAUTH_COOKIE,
  OAUTH_COOKIE_OPTIONS,
  OAUTH_TTL_SECONDS,
  sealAttempt,
} from "@/lib/dzbuild/oauth";

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60_000;

export async function GET() {
  const access = await requireVendor();
  if (!access.ok) return redirectNoAccess(access.reason);

  const config = getDzbuildConfig();
  if (!config) return redirectOutcome("unavailable");

  if (!(await checkRateLimit(`dzbuild-connect:${access.vendorId}`, MAX_ATTEMPTS, WINDOW_MS)))
    return redirectOutcome("rate_limited");

  const attempt = createAttempt(access.vendorId);
  const res = redirectTo(authorizeUrl(config, attempt));
  res.cookies.set(OAUTH_COOKIE, sealAttempt(attempt), { ...OAUTH_COOKIE_OPTIONS, maxAge: OAUTH_TTL_SECONDS });
  return res;
}
