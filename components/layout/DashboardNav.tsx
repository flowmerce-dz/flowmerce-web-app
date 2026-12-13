"use client";

// Navigation de l'espace vendeur, groupée par usage : le travail quotidien
// (réclamations, clients, analyse) avant les réglages, que l'on ouvre une fois
// puis rarement. Un lien par ligne, une seule couleur d'accent pour la page
// courante.

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Bell,
  FileText,
  Inbox,
  Key,
  LayoutDashboard,
  ShieldCheck,
  Truck,
  Users,
  type LucideIcon,
} from "lucide-react";
import { SITE_LINKS } from "@/components/layout/siteLinks";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

type NavLink = { href: string; label: string; Icon: LucideIcon; exact?: boolean };

const NAV_GROUPS: { title: string | null; links: NavLink[] }[] = [
  {
    title: null,
    links: [{ href: "/dashboard", label: "Tableau de bord", Icon: LayoutDashboard, exact: true }],
  },
  {
    title: "Activité",
    links: [
      { href: "/dashboard/claims", label: "Réclamations", Icon: Inbox },
      { href: "/dashboard/customers", label: "Clients", Icon: Users },
      { href: "/dashboard/analytics/products", label: "Analyse produits", Icon: BarChart3 },
    ],
  },
  {
    title: "Configuration",
    links: [
      { href: "/dashboard/return-policy", label: "Politique de retour", Icon: FileText },
      { href: "/dashboard/delivery", label: "Intégration livraison", Icon: Truck },
      { href: "/dashboard/notifications", label: "Notifications", Icon: Bell },
      { href: "/dashboard/api-keys", label: "Clés API", Icon: Key },
    ],
  },
];

const ITEM =
  "group flex h-9 items-center gap-3 rounded-control px-3 text-[13.5px] transition-colors";
const ITEM_IDLE = "font-medium text-body hover:bg-page hover:text-ink active:bg-line";
const ITEM_ACTIVE = "bg-brand-soft font-semibold text-brand-ink";
const ICON_IDLE = "text-faint transition-colors group-hover:text-body";
const GROUP_TITLE = "mb-1 px-3 text-[12px] font-medium text-faint";

export function DashboardNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();

  const isActive = (href: string, exact = false) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");

  return (
    <nav aria-label="Navigation principale" className="flex flex-1 flex-col overflow-y-auto px-3 py-4">
      <div className="flex flex-col gap-5">
        {NAV_GROUPS.map(({ title, links }) => {
          const headingId = title ? `nav-${title.toLowerCase()}` : undefined;
          return (
            <div key={title ?? "home"}>
              {title && (
                <p id={headingId} className={GROUP_TITLE}>
                  {title}
                </p>
              )}
              <ul aria-labelledby={headingId} className="m-0 flex list-none flex-col gap-0.5 p-0">
                {links.map(({ href, label, Icon, exact }) => {
                  const active = isActive(href, exact);
                  return (
                    <li key={href}>
                      <Link
                        href={href}
                        aria-current={active ? "page" : undefined}
                        className={`${ITEM} ${active ? ITEM_ACTIVE : ITEM_IDLE} ${FOCUS}`}
                      >
                        <Icon
                          size={16}
                          strokeWidth={1.75}
                          aria-hidden
                          className={`shrink-0 ${active ? "text-brand-ink" : ICON_IDLE}`}
                        />
                        <span className="min-w-0 truncate">{label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}

        {isAdmin && (
          <div>
            <p id="nav-administration" className={GROUP_TITLE}>
              Administration
            </p>
            <ul aria-labelledby="nav-administration" className="m-0 list-none p-0">
              <li>
                <Link
                  href="/admin/vendors"
                  className={`${ITEM} font-medium text-body hover:bg-warning-soft hover:text-warning active:bg-warning-line ${FOCUS}`}
                >
                  <ShieldCheck
                    size={16}
                    strokeWidth={1.75}
                    aria-hidden
                    className="shrink-0 text-faint transition-colors group-hover:text-warning"
                  />
                  <span className="min-w-0 truncate">Panel admin</span>
                </Link>
              </li>
            </ul>
          </div>
        )}
      </div>

      {/* `mt-auto` colle la section au bas de la nav quand le menu est plus court
          que la colonne ; la marge s'annule d'elle-même dès que ça déborde, donc
          les liens restent atteignables au défilement. Pas d'état actif : ces
          pages ne rendent pas le sidebar, et `href="/"` matcherait tout. */}
      <div className="mt-auto pt-6">
        <p id="nav-site" className={GROUP_TITLE}>
          Site
        </p>
        <ul aria-labelledby="nav-site" className="m-0 flex list-none flex-col gap-0.5 p-0">
          {SITE_LINKS.map(({ href, label, Icon }) => (
            <li key={href}>
              <Link href={href} className={`${ITEM} ${ITEM_IDLE} ${FOCUS}`}>
                <Icon size={16} strokeWidth={1.75} aria-hidden className={`shrink-0 ${ICON_IDLE}`} />
                <span className="min-w-0 truncate">{label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
