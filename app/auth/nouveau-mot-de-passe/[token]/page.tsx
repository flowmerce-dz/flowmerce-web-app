import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle } from "lucide-react";
import {
  AuthShell,
  AUTH_ASIDE_TEXT,
  AUTH_ASIDE_TITLE,
  AUTH_BTN_PRIMARY,
  AUTH_LINK,
  AUTH_NOTICE_ERROR,
} from "@/components/auth/AuthShell";
import { prisma } from "@/lib/prisma";
import { NOINDEX } from "@/lib/seo";
import { checkPasswordReset } from "@/lib/services/password-reset";
import { NewPasswordForm } from "./NewPasswordForm";

export const metadata: Metadata = {
  title: "Nouveau mot de passe",
  // Le jeton est dans l'URL : jamais indexée. Referer et cache : next.config.ts.
  robots: NOINDEX,
};

export default async function NewPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Ouvrir la page ne consomme pas le lien : certaines messageries le visitent avant l'utilisateur.
  const check = await checkPasswordReset(token);
  const user = check.ok
    ? await prisma.user.findUnique({ where: { id: check.userId }, select: { email: true } })
    : null;

  const shell = {
    aside: (
      <div>
        <p className={AUTH_ASIDE_TITLE}>Espace vendeur</p>
        <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>
          Après le changement, vos autres appareils seront déconnectés. Vous vous connecterez avec le
          nouveau mot de passe.
        </p>
      </div>
    ),
    footer: (
      <Link href="/auth/login" className={AUTH_LINK}>
        Revenir à la connexion
      </Link>
    ),
  };

  if (!user) {
    const expired = !check.ok && check.reason === "EXPIRED";
    return (
      <AuthShell
        title={expired ? "Lien expiré" : "Lien invalide"}
        subtitle="Impossible de changer le mot de passe avec ce lien."
        {...shell}
      >
        <p role="alert" className={AUTH_NOTICE_ERROR}>
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          <span>
            {expired
              ? "Ce lien a expiré : il était valable 1 heure."
              : "Ce lien n’est pas valide, a déjà été utilisé ou a été remplacé par un plus récent."}
          </span>
        </p>
        <Link href="/auth/mot-de-passe-oublie" className={`${AUTH_BTN_PRIMARY} mt-6 w-full`}>
          Demander un nouveau lien
        </Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Nouveau mot de passe" subtitle={`Compte : ${user.email}`} {...shell}>
      <NewPasswordForm token={token} email={user.email} />
    </AuthShell>
  );
}
