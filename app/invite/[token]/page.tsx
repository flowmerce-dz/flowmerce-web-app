import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle } from "lucide-react";
import { AuthShell, AUTH_LINK } from "@/components/auth/AuthShell";
import { prisma } from "@/lib/prisma";
import { checkInvitation } from "@/lib/services/invitation";
import { InviteForm } from "./InviteForm";

export const metadata: Metadata = {
  title: "Activer votre compte | Flowmerce",
  // Le jeton est dans l'URL : la page ne doit pas être indexée.
  robots: { index: false, follow: false },
};

function InviteAside() {
  return (
    <div>
      <p className="text-lg font-bold leading-tight text-white">Bienvenue sur Flowmerce</p>
      <p className="mt-2 text-[14px] leading-relaxed text-white/70">
        Votre compte marchand a été créé par notre équipe. Il ne reste qu’à choisir votre mot de
        passe.
      </p>
    </div>
  );
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const check = await checkInvitation(token);

  const user = check.ok
    ? await prisma.user.findUnique({ where: { id: check.userId }, select: { email: true } })
    : null;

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
        eyebrow="Invitation"
        title={expired ? "Lien expiré" : "Lien invalide"}
        subtitle="Impossible d’activer le compte avec ce lien."
        aside={<InviteAside />}
        footer={footer}
      >
        <p
          role="alert"
          className="flex items-start gap-2.5 rounded-control bg-red-50 px-3.5 py-3 text-[13px] text-red-700"
        >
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
      eyebrow="Invitation"
      title="Définissez votre mot de passe"
      subtitle={`Compte : ${user.email}`}
      aside={<InviteAside />}
      footer={footer}
    >
      <InviteForm token={token} email={user.email} />
    </AuthShell>
  );
}
