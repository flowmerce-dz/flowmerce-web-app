import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";
import { getSessionServer } from "@/lib/getSession";
import { redirect } from "next/navigation";
import { VendorSidebar } from "@/components/layout/VendorSidebar";
import { SidebarLogo } from "@/components/layout/SidebarChrome";
import { SidebarShell } from "@/components/layout/SidebarShell";
import { SessionProvider } from "next-auth/react";
import { assertPartnerSessionActive, partnerSignOutUrl } from "@/lib/partners/session";
import { vendorIntegration } from "@/lib/vendor-integration";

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

  // Calculée côté serveur : aucune URL venant de l'utilisateur. `/` = sortie
  // habituelle : le bouton garde alors son comportement d'origine.
  const signOutUrl = await partnerSignOutUrl(session);
  const afterSignOutUrl = signOutUrl === "/" ? undefined : signOutUrl;
  // « Clés API » ou « Applications » selon l'origine du compte.
  const integration = await vendorIntegration(session.user.id);

  return (
    <SessionProvider session={session}>
      <SidebarShell
        sidebar={
          <VendorSidebar user={session.user} integration={integration} afterSignOutUrl={afterSignOutUrl} />
        }
        brand={<SidebarLogo />}
      >
        {children}
      </SidebarShell>
    </SessionProvider>
  );
}
