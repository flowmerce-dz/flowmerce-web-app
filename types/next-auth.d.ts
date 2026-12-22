import "next-auth";
import "next-auth/jwt";

/** Provenance de la session : mot de passe ou ticket d'une plateforme partenaire. */
type AuthMethod = "password" | "partner";

declare module "next-auth" {
  interface User {
    role: string;
    vendorId: string | null;
    vendorStatus: string | null;
    // Posés uniquement par le fournisseur partner-ticket.
    authMethod?: AuthMethod;
    partnerAppId?: string | null;
    partnerLinkId?: string | null;
  }

  interface Session {
    user: {
      id: string;
      email: string;
      name: string;
      role: string;
      vendorId: string | null;
      vendorStatus: string | null;
      authMethod: AuthMethod;
      partnerAppId: string | null;
      partnerLinkId: string | null;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    role: string;
    vendorId: string | null;
    vendorStatus: string | null;
    authMethod: AuthMethod;
    partnerAppId: string | null;
    partnerLinkId: string | null;
    /** Dernière vérification réussie d'une session partenaire (ms, epoch). */
    partnerCheckedAt?: number | null;
    /** Ouverture d'une session partenaire (ms, epoch) : elle dure 12 heures au plus. */
    partnerOpenedAt?: number | null;
  }
}
