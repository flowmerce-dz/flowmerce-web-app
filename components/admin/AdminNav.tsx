"use client";

// Navigation du panel admin, sur le modèle de la sidebar vendeur : la gestion
// des comptes, la documentation interne, puis le passage vers l'espace vendeur.

import { usePathname } from "next/navigation";
import { ClipboardList, FileCode2, FileWarning, LayoutDashboard, ListTodo, Plug, Store } from "lucide-react";
import { SidebarNavGroup, SidebarSiteLinks, type SidebarLink } from "@/components/layout/SidebarNav";

const NAV_GROUPS: { id: string; title: string; links: SidebarLink[] }[] = [
  {
    id: "gestion",
    title: "Gestion",
    links: [
      { href: "/admin/waitlist", label: "Liste d’attente", Icon: ListTodo },
      { href: "/admin/vendors", label: "Inscriptions", Icon: ClipboardList },
      { href: "/admin/clients", label: "Boutiques", Icon: Store },
      { href: "/admin/partenaires", label: "Applications", Icon: Plug },
      { href: "/admin/claims", label: "Réclamations", Icon: FileWarning },
    ],
  },
  {
    id: "documentation",
    title: "Documentation",
    links: [{ href: "/admin/livraison", label: "API livraison", Icon: FileCode2 }],
  },
];

const SPACE_LINKS: SidebarLink[] = [
  { href: "/dashboard", label: "Espace vendeur", Icon: LayoutDashboard },
];

export function AdminNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Navigation de l’administration" className="flex flex-1 flex-col overflow-y-auto px-3 py-4">
      <div className="flex flex-col gap-5">
        {NAV_GROUPS.map((g) => (
          <SidebarNavGroup key={g.id} id={g.id} title={g.title} links={g.links} pathname={pathname} />
        ))}
        <SidebarNavGroup id="espaces" title="Espaces" links={SPACE_LINKS} pathname={null} />
      </div>
      <SidebarSiteLinks />
    </nav>
  );
}
