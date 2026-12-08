import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { env } from "./env";
import { authConfig } from "@/auth.config";
import {
  authorizePartnerTicket,
  authorizePassword,
  jwtCallback,
  sessionCallback,
} from "./auth-callbacks";

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  secret: env.AUTH_SECRET,
  session: { strategy: "jwt" },
  providers: [
    Credentials({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Mot de passe", type: "password" },
      },
      authorize: authorizePassword,
    }),
    // Ouverture depuis une plateforme partenaire (GET /connect/entree).
    Credentials({
      id: "partner-ticket",
      name: "partner-ticket",
      credentials: { ticket: {} },
      authorize: authorizePartnerTicket,
    }),
  ],
  callbacks: {
    jwt: jwtCallback,
    session: sessionCallback,
  },
});
