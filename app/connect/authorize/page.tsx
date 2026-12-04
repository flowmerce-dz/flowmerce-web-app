import type { Metadata } from "next";
import { AlertCircle } from "lucide-react";
import { AuthShell } from "@/components/auth/AuthShell";
import { auth } from "@/lib/auth";
import { log } from "@/lib/logger";
import { getAuthorizeView, type AuthorizeView } from "@/lib/partners/authorization";
import { AuthorizeForm } from "./AuthorizeForm";

// Page de consentement : jamais indexée, toujours rendue à la demande
// (session et état de la demande changent à chaque visite).
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Autoriser la connexion | Flowmerce",
  robots: { index: false, follow: false },
};

function ConnectAside() {
  return (
    <div>
      <p className="text-lg font-bold leading-tight text-paper">Connexion à une plateforme</p>
      <p className="mt-2 text-[14px] leading-relaxed text-on-ink">
        Vous gardez la main : vous pouvez refuser, et révoquer l’accès à tout moment depuis
        votre tableau de bord.
      </p>
    </div>
  );
}

function Panel({
  subtitle,
  children,
}: {
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <AuthShell
      title="Autoriser la connexion"
      subtitle={subtitle}
      aside={<ConnectAside />}
      footer="Flowmerce ne partage vos informations qu’avec la plateforme à l’origine de la demande."
    >
      {children}
    </AuthShell>
  );
}

function ErrorPanel({ message }: { message: string }) {
  return (
    <Panel subtitle="Cette demande ne peut pas être traitée.">
      <p
        role="alert"
        className="flex items-start gap-2.5 rounded-control bg-error-soft px-3.5 py-3 text-[13px] text-error"
      >
        <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
        {message}
      </p>
    </Panel>
  );
}

const INVALID = "Cette demande de connexion n’est plus valide (expirée ou déjà utilisée). Recommencez depuis votre plateforme.";

export default async function ConnectAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<{ request?: string | string[] }>;
}) {
  const { request } = await searchParams;
  const token = typeof request === "string" ? request : "";
  if (!token) return <ErrorPanel message={INVALID} />;

  let view: AuthorizeView;
  try {
    view = await getAuthorizeView(token, await auth());
  } catch (err) {
    // Aucun jeton dans le journal.
    log.error("connect/authorize: vue indisponible", {
      error: err instanceof Error ? err.name : "unknown",
    });
    return <ErrorPanel message="Service temporairement indisponible. Réessayez dans un instant." />;
  }
  if (view.kind === "invalid") return <ErrorPanel message={INVALID} />;

  return (
    <Panel subtitle="Vérifiez les informations avant d’autoriser.">
      <AuthorizeForm token={token} view={view} />
    </Panel>
  );
}
