import NextAuth from "next-auth";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { authConfig } from "./auth.config";
import { LOCALE_LOCK_HEADER } from "./i18n/config";

const { auth } = NextAuth(authConfig);

// `auth` reste appelé tel quel : l'envelopper dans un middleware personnalisé
// désactiverait sa redirection vers la page de connexion.
const authProxy = auth as unknown as (req: NextRequest, ev: NextFetchEvent) => Promise<Response>;

/**
 * Admin : non traduit, toujours en français et de gauche à droite. Quand la
 * requête est autorisée (réponse « next »), on ajoute un en-tête de requête
 * que lit i18n/request.ts. Les redirections d'authentification sont rendues
 * sans changement.
 */
export async function proxy(request: NextRequest, event: NextFetchEvent) {
  const response = await authProxy(request, event);
  if (
    !request.nextUrl.pathname.startsWith("/admin") ||
    response.headers.get("x-middleware-next") !== "1"
  ) {
    return response;
  }

  const headers = new Headers(request.headers);
  headers.set(LOCALE_LOCK_HEADER, "fr");
  const next = NextResponse.next({ request: { headers } });
  for (const cookie of response.headers.getSetCookie()) next.headers.append("set-cookie", cookie);
  return next;
}

export const config = {
  matcher: ["/dashboard/:path*", "/admin/:path*"],
};
