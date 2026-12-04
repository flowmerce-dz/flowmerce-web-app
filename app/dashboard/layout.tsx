import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";
import { getSessionServer } from "@/lib/getSession";
import { redirect } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { SignOutButton } from "@/components/layout/SignOutButton";
import { DashboardNav } from "@/components/layout/DashboardNav";
import { SidebarShell } from "@/components/layout/SidebarShell";
import { SessionProvider } from "next-auth/react";
import { assertPartnerSessionActive, partnerSignOutUrl } from "@/lib/partners/session";
import { vendorIntegration } from "@/lib/vendor-integration";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

// Espace privé : jamais indexé, même si la redirection vers la connexion
// venait à disparaître.
export const metadata: Metadata = { robots: NOINDEX };

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");

  // Couvre aussi les pages qui n'appellent pas checkVendorAccess.
  await assertPartnerSessionActive(session);

  const user = session.user;
  // Calculée côté serveur : aucune URL venant de l'utilisateur. `/` = sortie
  // habituelle : le bouton garde alors son comportement d'origine.
  const signOutUrl = await partnerSignOutUrl(session);
  const afterSignOutUrl = signOutUrl === "/" ? undefined : signOutUrl;
  const initial = user?.name?.[0]?.toUpperCase() ?? "V";
  // « Clés API » ou « Applications » selon l'origine du compte.
  const integration = await vendorIntegration(user.id);

  const sidebar = (
    <>
      <div className="border-b border-line px-5 pb-4 pt-5">
        <Link href="/" className={`inline-flex rounded-control ${FOCUS}`}>
          <Image
            src="/logos/logo-lockup.svg"
            alt="Flowmerce"
            width={132}
            height={26}
            priority
          />
        </Link>
        <p className="mt-2 text-[11px] text-faint">Espace vendeur</p>
      </div>

      <DashboardNav isAdmin={user?.role === "ADMIN"} integration={integration} />

      <div className="mt-auto border-t border-line px-4 py-3">
        <div className="mb-3 flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-on-brand"
          >
            {initial}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold leading-none text-ink">
              {user?.name}
            </span>
            <span className="mt-1 block truncate text-[11px] leading-none text-body">
              {user?.email}
            </span>
          </span>
        </div>
        <SignOutButton afterSignOutUrl={afterSignOutUrl} />
      </div>
    </>
  );

  return (
    <SessionProvider session={session}>
      <SidebarShell sidebar={sidebar}>{children}</SidebarShell>
    </SessionProvider>
  );
}
