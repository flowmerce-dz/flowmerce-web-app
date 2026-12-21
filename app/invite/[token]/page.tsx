import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle } from "lucide-react";
import {
  AuthShell,
  AUTH_ASIDE_TEXT,
  AUTH_ASIDE_TITLE,
  AUTH_LINK,
  AUTH_NOTICE_ERROR,
} from "@/components/auth/AuthShell";
import { prisma } from "@/lib/prisma";
import { checkInvitation } from "@/lib/services/invitation";
import { isVendorCategory } from "@/lib/vendor-categories";
import { InviteForm } from "./InviteForm";

export const metadata: Metadata = {
  title: "Activer votre compte",
  // Le jeton est dans l'URL : la page ne doit pas être indexée.
  robots: { index: false, follow: false },
};

function InviteAside() {
  return (
    <div>
      <p className={AUTH_ASIDE_TITLE}>Bienvenue sur Flowmerce</p>
      <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>
        Votre compte marchand a été créé par notre équipe. Indiquez ce que vous vendez et choisissez
        votre mot de passe pour l’activer.
      </p>
    </div>
  );
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const check = await checkInvitation(token);

  const user = check.ok
    ? await prisma.user.findUnique({
        where:  { id: check.userId },
        select: { email: true, vendor: { select: { vendorCategories: true } } },
      })
    : null;

  // Invitation envoyée avant le choix par le marchand : l'admin avait déjà
  // saisi des catégories. On les précoche, sans les valeurs hors liste, que
  // la validation refuserait.
  const initialCategories = (user?.vendor?.vendorCategories ?? []).filter(isVendorCategory);

  const footer = (
    <>
      Déjà activé ?{" "}
      <Link href="/auth/login" className={AUTH_LINK}>
        Se connecter
      </Link>
    </>
  );

  if (!user) {
    const expired = !check.ok && check.reason === "EXPIRED";
    return (
      <AuthShell
        title={expired ? "Lien expiré" : "Lien invalide"}
        subtitle="Impossible d’activer le compte avec ce lien."
        aside={<InviteAside />}
        footer={footer}
      >
        <p role="alert" className={AUTH_NOTICE_ERROR}>
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          <span>
            {expired
              ? "Ce lien d’invitation a expiré : il était valable 48 heures."
              : "Ce lien d’invitation n’est pas valide ou a déjà été utilisé."}{" "}
            Contactez-nous pour recevoir une nouvelle invitation.
          </span>
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Activez votre compte"
      subtitle={`Compte : ${user.email}`}
      aside={<InviteAside />}
      footer={footer}
    >
      <InviteForm token={token} email={user.email} initialCategories={initialCategories} />
    </AuthShell>
  );
}
