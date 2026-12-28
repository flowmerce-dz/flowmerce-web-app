import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle } from "lucide-react";
import { AuthShell, AUTH_BTN_PRIMARY, AUTH_LINK } from "@/components/auth/AuthShell";

// Arrivée par un lien d'ouverture refusé (/connect/entree) : aucun détail technique.
export const metadata: Metadata = {
  title: "Lien expiré | Flowmerce",
  robots: { index: false, follow: false },
};

function ErreurAside() {
  return (
    <div>
      <p className="text-lg font-bold leading-tight text-paper">Espace vendeur</p>
      <p className="mt-2 text-[14px] leading-relaxed text-on-ink">
        Vos réclamations, votre politique de retour et vos décisions, au même endroit.
      </p>
    </div>
  );
}

export default function ConnectErreurPage() {
  return (
    <AuthShell
      title="Lien expiré"
      subtitle="Ce lien de connexion n’est plus valable."
      aside={<ErreurAside />}
      footer={
        <>
          Pas encore de compte ?{" "}
          <Link href="/auth/register" className={AUTH_LINK}>
            S’inscrire
          </Link>
        </>
      }
    >
      <p
        role="alert"
        className="mb-6 flex items-start gap-2.5 rounded-control bg-error-soft px-3.5 py-3 text-[13px] text-error"
      >
        <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
        Le lien a expiré ou a déjà été utilisé.
      </p>

      <p className="text-[14px] leading-relaxed text-body">
        Ouvrez de nouveau Flowmerce depuis votre plateforme pour obtenir un nouveau lien,
        ou connectez-vous avec votre email et votre mot de passe.
      </p>

      <Link href="/auth/login" className={`${AUTH_BTN_PRIMARY} mt-6 w-full`}>
        Se connecter
      </Link>
    </AuthShell>
  );
}
