import type { Metadata } from "next";
import { PortalFrame } from "@/components/partners/portal/PortalFrame";
import { ActivationForm } from "@/components/partners/portal/ActivationForm";

export const metadata: Metadata = {
  title: "Activation — Espace partenaire | Flowmerce",
  robots: { index: false, follow: false },
};

export default function PartnerActivationPage() {
  return (
    <PortalFrame narrow>
      <h1 className="text-3xl font-extrabold tracking-[-0.03em] text-ink">Activer votre espace partenaire</h1>
      <p className="mt-3 mb-6 text-[14px] text-body leading-relaxed">
        Choisissez votre mot de passe. Vous générerez ensuite votre client_secret depuis votre espace.
      </p>
      <ActivationForm />
    </PortalFrame>
  );
}
