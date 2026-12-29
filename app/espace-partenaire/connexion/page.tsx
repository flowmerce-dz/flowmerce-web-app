import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { PORTAL_COOKIE, readPortalSession } from "@/lib/partners/portal";
import { PortalFrame } from "@/components/partners/portal/PortalFrame";
import { LoginForm } from "@/components/partners/portal/LoginForm";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";

export const metadata: Metadata = {
  title: "Connexion — Espace partenaire | Flowmerce",
  robots: { index: false, follow: false },
};

export default async function PartnerLoginPage() {
  if (await readPortalSession((await cookies()).get(PORTAL_COOKIE)?.value)) redirect("/espace-partenaire");
  return (
    <PortalFrame narrow>
      <h1 className="text-3xl font-extrabold tracking-[-0.03em] text-ink">Espace partenaire</h1>
      <p className="mt-3 mb-6 text-[14px] text-body leading-relaxed">
        Connectez-vous avec l’adresse e-mail de votre plateforme.
      </p>
      <LoginForm />
      <p className="mt-5 text-[13px] text-body leading-relaxed">
        Mot de passe oublié ? Demandez à Flowmerce une nouvelle invitation : elle vous permettra d’en choisir un autre.
        {/* Candidature : page du programme partenaires, masquée avec lui (lib/partner-program.ts). */}
        {PARTNER_PROGRAM_ENABLED && (
          <>
            {" "}Pas encore partenaire ?{" "}
            <Link href="/devenir-partenaire" className="font-semibold text-brand-ink hover:underline">Envoyer une candidature</Link>.
          </>
        )}
      </p>
    </PortalFrame>
  );
}
