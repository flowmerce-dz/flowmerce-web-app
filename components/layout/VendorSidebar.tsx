// Contenu de la sidebar de l'espace vendeur : marque, navigation, compte.
// Rendu par app/dashboard/layout.tsx dans <SidebarShell>.

import { DashboardNav } from "@/components/layout/DashboardNav";
import { SidebarAccount, SidebarHeader } from "@/components/layout/SidebarChrome";
import type { VendorIntegration } from "@/lib/vendor-integration";

export function VendorSidebar({
  user,
  integration,
  afterSignOutUrl,
}: {
  user: { name?: string | null; email?: string | null; role?: string | null } | undefined;
  integration: VendorIntegration;
  /** Destination après déconnexion (site du partenaire), sinon l'accueil. */
  afterSignOutUrl?: string;
}) {
  return (
    <>
      <SidebarHeader space="Espace vendeur" />
      <DashboardNav isAdmin={user?.role === "ADMIN"} integration={integration} />
      <SidebarAccount
        name={user?.name}
        email={user?.email}
        fallbackInitial="V"
        afterSignOutUrl={afterSignOutUrl}
      />
    </>
  );
}
