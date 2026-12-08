"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, Bell, FileText, Inbox, Key, LayoutDashboard, Plug, ShieldCheck, Users } from "lucide-react";
import { SITE_LINKS } from "@/components/layout/siteLinks";
import type { VendorIntegration } from "@/lib/vendor-integration";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const NAV_LINKS = [
  {
    href: "/dashboard",
    label: "Tableau de bord",
    sublabel: "Vue d’ensemble",
    Icon: LayoutDashboard,
    exact: true,
  },
  {
    href: "/dashboard/return-policy",
    label: "Politique de retour",
    sublabel: "Vos règles",
    Icon: FileText,
    exact: false,
  },
  {
    href: "/dashboard/api-keys",
    label: "Clés API",
    sublabel: "Intégration et accès",
    Icon: Key,
    exact: false,
  },
  {
    href: "/dashboard/applications",
    label: "Applications",
    sublabel: "Plateformes connectées",
    Icon: Plug,
    exact: false,
  },
  {
    href: "/dashboard/claims",
    label: "Réclamations",
    sublabel: "Demandes clients",
    Icon: Inbox,
    exact: false,
  },
  {
    href: "/dashboard/customers",
    label: "Clients",
    sublabel: "Historique et risque",
    Icon: Users,
    exact: false,
  },
  {
    href: "/dashboard/analytics/products",
    label: "Analyse produits",
    sublabel: "Produits les plus retournés",
    Icon: BarChart3,
    exact: false,
  },
  {
    href: "/dashboard/notifications",
    label: "Notifications",
    sublabel: "Telegram et autres canaux",
    Icon: Bell,
    exact: false,
  },
];

/** Pages d'intégration selon l'origine du compte (lib/vendor-integration.ts). */
function isVisible(href: string, integration: VendorIntegration): boolean {
  if (href === "/dashboard/api-keys") return integration.apiKeys;
  if (href === "/dashboard/applications") return integration.applications;
  return true;
}

export function DashboardNav({ isAdmin, integration }: { isAdmin: boolean; integration: VendorIntegration }) {
  const pathname = usePathname();

  const isActive = (href: string, exact: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");

  return (
    <nav aria-label="Navigation principale" className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-4">
      <p className="mb-2 px-3 text-[12px] font-medium text-faint">
        Menu
      </p>

      {NAV_LINKS.filter(({ href }) => isVisible(href, integration)).map(({ href, label, sublabel, Icon, exact }) => {
        const active = isActive(href, exact);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`group flex items-center gap-2.5 rounded-control px-3 py-2 transition-colors ${FOCUS} ${
              active ? "bg-brand-soft text-brand-ink" : "text-body hover:bg-page hover:text-ink active:bg-line"
            }`}
          >
            <span
              aria-hidden
              className={`flex size-5 shrink-0 items-center justify-center transition-colors ${
                active ? "text-brand-ink" : "text-faint group-hover:text-body"
              }`}
            >
              <Icon size={15} strokeWidth={1.75} />
            </span>
            <span className="min-w-0">
              <span
                className={`block text-[13px] leading-none ${active ? "font-semibold" : "font-medium"}`}
              >
                {label}
              </span>
              <span className="mt-1 block text-[11px] leading-none text-faint">{sublabel}</span>
            </span>
          </Link>
        );
      })}

      {isAdmin && (
        <>
          <div className="my-2 border-t border-line" />
          <Link
            href="/admin/vendors"
            className={`group flex items-center gap-2.5 rounded-control px-3 py-2 text-body transition-colors hover:bg-warning-soft hover:text-warning active:bg-warning-line ${FOCUS}`}
          >
            <span
              aria-hidden
              className="flex size-5 shrink-0 items-center justify-center text-faint transition-colors group-hover:text-warning"
            >
              <ShieldCheck size={15} strokeWidth={1.75} />
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-medium leading-none">Panel admin</span>
              <span className="mt-1 block text-[11px] leading-none text-faint">
                Gestion des vendeurs
              </span>
            </span>
          </Link>
        </>
      )}

      {/* `mt-auto` colle la section au bas de la nav quand le menu est plus court
          que la colonne ; la marge s'annule d'elle-même dès que ça déborde, donc
          les liens restent atteignables au défilement. Pas d'état actif : ces
          pages ne rendent pas le sidebar, et `href="/"` matcherait tout. */}
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-3">
        <p className="mb-1 px-3 text-[12px] font-medium text-faint">
          Site
        </p>

        {SITE_LINKS.map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={href}
            className={`group flex items-center gap-2.5 rounded-control px-3 py-2 text-body transition-colors hover:bg-page hover:text-ink active:bg-line ${FOCUS}`}
          >
            <span
              aria-hidden
              className="flex size-5 shrink-0 items-center justify-center text-faint transition-colors group-hover:text-body"
            >
              <Icon size={15} strokeWidth={1.75} />
            </span>
            <span className="min-w-0 truncate text-[13px] font-medium leading-none">{label}</span>
          </Link>
        ))}
      </div>
    </nav>
  );
}
