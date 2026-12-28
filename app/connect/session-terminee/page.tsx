"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { signOut } from "next-auth/react";
import { Info } from "lucide-react";
import { AuthShell, AUTH_BTN_PRIMARY, AUTH_LINK } from "@/components/auth/AuthShell";

// Arrivée depuis le tableau de bord quand la liaison partenaire de la session
// est révoquée ou le partenaire suspendu. Un Server Component ne peut pas
// effacer les cookies : la session est fermée ici, côté client.

function SessionTermineeAside() {
  return (
    <div>
      <p className="text-lg font-bold leading-tight text-paper">Espace vendeur</p>
      <p className="mt-2 text-[14px] leading-relaxed text-on-ink">
        Vos réclamations, votre politique de retour et vos décisions, au même endroit.
      </p>
    </div>
  );
}

export default function SessionTermineePage() {
  // Un seul appel, même si l'effet est rejoué (mode strict en développement).
  const signedOut = useRef(false);

  useEffect(() => {
    if (signedOut.current) return;
    signedOut.current = true;
    signOut({ callbackUrl: "/auth/login" });
  }, []);

  return (
    <AuthShell
      title="Session terminée"
      subtitle="Vous avez été déconnecté."
      aside={<SessionTermineeAside />}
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
        role="status"
        className="mb-6 flex items-start gap-2.5 rounded-control bg-warning-soft px-3.5 py-3 text-[13px] text-warning"
      >
        <Info size={16} className="mt-px shrink-0" aria-hidden />
        Votre session via la plateforme partenaire a pris fin.
      </p>

      <p className="text-[14px] leading-relaxed text-body">
        La plateforme a été déconnectée de votre compte ou n’est plus disponible. Ouvrez de
        nouveau Flowmerce depuis une plateforme active, ou connectez-vous avec votre email et
        votre mot de passe.
      </p>

      <Link href="/auth/login" className={`${AUTH_BTN_PRIMARY} mt-6 w-full`}>
        Se connecter
      </Link>
    </AuthShell>
  );
}
