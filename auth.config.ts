import type { NextAuthConfig } from "next-auth";
import { NextResponse } from "next/server";
import { DASHBOARD_PATH_HEADER } from "@/lib/terms";

export const authConfig = {
  pages: { signIn: "/auth/login" },
  providers: [],
  callbacks: {
    authorized({ auth, request: { nextUrl, headers } }) {
      const isLoggedIn = !!auth?.user;
      const isProtected =
        nextUrl.pathname.startsWith("/dashboard") ||
        nextUrl.pathname.startsWith("/admin");
      if (isProtected && !isLoggedIn) return false;
      if (!nextUrl.pathname.startsWith("/dashboard")) return true;

      // Page demandée, pour y revenir après l'acceptation des conditions
      // (lib/terms-guard.ts) : un Server Component ne connaît pas son adresse.
      const forwarded = new Headers(headers);
      forwarded.set(DASHBOARD_PATH_HEADER, nextUrl.pathname);
      return NextResponse.next({ request: { headers: forwarded } });
    },
  },
} satisfies NextAuthConfig;
