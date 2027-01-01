// Écran montré avant le tableau de bord à un marchand qui n'a pas accepté la
// version actuelle des conditions (lib/terms-guard.ts y redirige).

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell, AUTH_ASIDE_TEXT, AUTH_ASIDE_TITLE } from "@/components/auth/AuthShell";
import { getSessionServer } from "@/lib/getSession";
import { safeLoginCallback } from "@/lib/login-callback-url";
import { assertPartnerSessionActive, partnerSignOutUrl } from "@/lib/partners/session";
import { NOINDEX } from "@/lib/seo";
import { mustAcceptTerms } from "@/lib/services/vendor-terms";
import { TERMS_SUMMARY } from "@/lib/terms";
import { AcceptTermsForm } from "./AcceptTermsForm";

export const metadata: Metadata = { title: "Accepter les conditions", robots: NOINDEX };

export default async function AcceptTermsPage({
  searchParams,
}: {
  searchParams: Promise<{ suite?: string | string[] }>;
}) {
  const { suite } = await searchParams;
  const next = safeLoginCallback(typeof suite === "string" ? suite : null) ?? "/dashboard";

  const session = await getSessionServer();
  if (!session) redirect(`/auth/login?callbackUrl=${encodeURIComponent(next)}`);
  await assertPartnerSessionActive(session);
  if (session.user.role === "ADMIN" || !(await mustAcceptTerms(session.user.id))) redirect(next);

  const signOutUrl = await partnerSignOutUrl(session);

  return (
    <AuthShell
      title="Conditions d’utilisation"
      subtitle="Une étape avant d’ouvrir votre espace vendeur."
      aside={
        <div>
          <p className={AUTH_ASIDE_TITLE}>Espace vendeur</p>
          <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>
            Vos réclamations, votre politique de retour et vos décisions, au même endroit.
          </p>
        </div>
      }
      footer={<>Compte : {session.user.email}</>}
    >
      <ul className="mb-6 flex list-disc flex-col gap-2 pl-5 text-[14px] leading-relaxed text-ink marker:text-faint">
        {TERMS_SUMMARY.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <AcceptTermsForm next={next} afterSignOutUrl={signOutUrl === "/" ? undefined : signOutUrl} />
    </AuthShell>
  );
}
