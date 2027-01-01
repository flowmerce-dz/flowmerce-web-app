"use client";

// Navigation de l'espace vendeur, groupée par usage : le travail quotidien
// (réclamations, clients, analyse) avant les réglages, que l'on ouvre une fois
// puis rarement.

import { usePathname } from "next/navigation";
import {
  BarChart3,
  Bell,
  FileText,
  Inbox,
  Key,
  LayoutDashboard,
  Plug,
  ShieldCheck,
  Store,
  Truck,
  UserX,
  Users,
} from "lucide-react";
import { SidebarNavGroup, SidebarSiteLinks, type SidebarLink } from "@/components/layout/SidebarNav";
import type { VendorIntegration } from "@/lib/vendor-integration";

const NAV_GROUPS: { id: string; title: string | null; links: SidebarLink[] }[] = [
  {
    id: "accueil",
    title: null,
    links: [{ href: "/dashboard", label: "Tableau de bord", Icon: LayoutDashboard, exact: true }],
  },
  {
    id: "activite",
    title: "Activité",
    links: [
      { href: "/dashboard/claims", label: "Réclamations", Icon: Inbox },
      { href: "/dashboard/customers", label: "Clients", Icon: Users },
      { href: "/dashboard/refusals", label: "Clients signalés", Icon: UserX },
      { href: "/dashboard/analytics/products", label: "Analyse produits", Icon: BarChart3 },
    ],
  },
  {
    id: "configuration",
    title: "Configuration",
    links: [
      { href: "/dashboard/return-policy", label: "Politique de retour", Icon: FileText },
      { href: "/dashboard/delivery", label: "Intégration livraison", Icon: Truck },
      { href: "/dashboard/notifications", label: "Notifications", Icon: Bell },
      { href: "/dashboard/api-keys", label: "Clés API", Icon: Key },
      { href: "/dashboard/applications", label: "Applications", Icon: Plug },
      { href: "/dashboard/profile", label: "Profil", Icon: Store },
    ],
  },
];

const ADMIN_LINKS: SidebarLink[] = [
  { href: "/admin/vendors", label: "Panel admin", Icon: ShieldCheck, tone: "warning" },
];

/** Pages d'intégration selon l'origine du compte (lib/vendor-integration.ts). */
function isVisible(href: string, integration: VendorIntegration): boolean {
  if (href === "/dashboard/api-keys") return integration.apiKeys;
  if (href === "/dashboard/applications") return integration.applications;
  return true;
}

export function DashboardNav({ isAdmin, integration }: { isAdmin: boolean; integration: VendorIntegration }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Navigation principale" className="flex flex-1 flex-col overflow-y-auto px-3 py-4">
      <div className="flex flex-col gap-5">
        {NAV_GROUPS.map((g) => (
          <SidebarNavGroup key={g.id} id={g.id} title={g.title} links={g.links.filter(({ href }) => isVisible(href, integration))} pathname={pathname} />
        ))}
        {isAdmin && (
          <SidebarNavGroup id="administration" title="Administration" links={ADMIN_LINKS} pathname={null} />
        )}
      </div>
      <SidebarSiteLinks />
    </nav>
  );
}
