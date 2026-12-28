// Contenu de la sidebar de l'espace vendeur : marque, navigation, compte.
// Rendu par app/dashboard/layout.tsx dans <SidebarShell>.

import { DashboardNav } from "@/components/layout/DashboardNav";
import { SidebarAccount, SidebarHeader } from "@/components/layout/SidebarChrome";

export function VendorSidebar({
  user,
}: {
  user: { name?: string | null; email?: string | null; role?: string | null } | undefined;
}) {
  return (
    <>
      <SidebarHeader space="Espace vendeur" />
      <DashboardNav isAdmin={user?.role === "ADMIN"} />
      <SidebarAccount name={user?.name} email={user?.email} fallbackInitial="V" />
    </>
  );
}
