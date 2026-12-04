import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { AuthShell, AUTH_LINK } from "@/components/auth/AuthShell";
import { WaitlistForm } from "@/components/waitlist/WaitlistForm";

export const metadata: Metadata = pageMetadata({
  title: "Liste d’attente",
  description:
    "Rejoignez la liste d’attente Flowmerce : notre équipe crée votre compte marchand et vous envoie un lien pour définir votre mot de passe.",
  path: "/liste-attente",
});

function WaitlistAside() {
  return (
    <div>
      <p className="text-lg font-bold leading-tight text-white">Accès sur invitation</p>
      <p className="mt-2 text-[14px] leading-relaxed text-white/70">
        Laissez-nous vos coordonnées : notre équipe crée votre compte marchand et vous envoie un
        lien pour définir votre mot de passe.
      </p>
    </div>
  );
}

export default function WaitlistPage() {
  return (
    <AuthShell
      title="Rejoindre la liste d’attente"
      subtitle="Quelques informations sur vous et votre boutique."
      aside={<WaitlistAside />}
      footer={
        <>
          Déjà un compte ?{" "}
          <Link href="/auth/login" className={AUTH_LINK}>
            Se connecter
          </Link>
        </>
      }
    >
      <WaitlistForm />
    </AuthShell>
  );
}
