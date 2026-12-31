import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell, AUTH_ASIDE_TEXT, AUTH_ASIDE_TITLE, AUTH_LINK } from "@/components/auth/AuthShell";
import { NOINDEX } from "@/lib/seo";
import { ForgotPasswordForm } from "./ForgotPasswordForm";

export const metadata: Metadata = { title: "Mot de passe oublié", robots: NOINDEX };

export default function ForgotPasswordPage() {
  return (
    <AuthShell
      title="Mot de passe oublié"
      subtitle="Recevez un lien par email pour en choisir un nouveau."
      aside={
        <div>
          <p className={AUTH_ASIDE_TITLE}>Espace vendeur</p>
          <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>
            Votre compte a été créé depuis YouCan, Shopify ou WooCommerce ? Ce lien vous permet aussi de
            choisir un premier mot de passe.
          </p>
        </div>
      }
      footer={
        <Link href="/auth/login" className={AUTH_LINK}>
          Revenir à la connexion
        </Link>
      }
    >
      <ForgotPasswordForm />
    </AuthShell>
  );
}
