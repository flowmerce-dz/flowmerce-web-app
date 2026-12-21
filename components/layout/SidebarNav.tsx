"use client";

// Briques de navigation communes aux sidebars vendeur (DashboardNav) et admin
// (AdminNav) : un groupe titré de liens sur une ligne, et les liens du site
// public collés en bas. Un seul rendu, une seule couleur d'accent pour la page
// courante.

import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { SITE_LINKS } from "@/components/layout/siteLinks";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

export type SidebarLink = {
  href: string;
  label: string;
  Icon: LucideIcon;
  /** Actif seulement sur l'URL exacte (ex. /dashboard). */
  exact?: boolean;
  /** Survol en ambre : sortie vers un autre espace (Panel admin). */
  tone?: "warning";
};

const ITEM =
  "group flex h-9 items-center gap-3 rounded-control px-3 text-[13.5px] transition-colors";
const ITEM_IDLE = "font-medium text-body hover:bg-page hover:text-ink active:bg-line";
const ITEM_WARNING =
  "font-medium text-body hover:bg-warning-soft hover:text-warning active:bg-warning-line";
const ITEM_ACTIVE = "bg-brand-soft font-semibold text-brand-ink";
const ICON_IDLE = "text-faint transition-colors group-hover:text-body";
const ICON_WARNING = "text-faint transition-colors group-hover:text-warning";
const GROUP_TITLE = "mb-1 px-3 text-[12px] font-medium text-faint";

export function isActivePath(pathname: string, href: string, exact = false) {
  return exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");
}

export function SidebarNavGroup({
  id,
  title,
  links,
  pathname,
}: {
  /** Identifiant du titre (aria-labelledby). */
  id: string;
  title: string | null;
  links: SidebarLink[];
  /** Null : aucun lien n'est marqué actif (liens hors de l'espace). */
  pathname: string | null;
}) {
  const headingId = title ? `nav-${id}` : undefined;
  return (
    <div>
      {title && (
        <p id={headingId} className={GROUP_TITLE}>
          {title}
        </p>
      )}
      <ul aria-labelledby={headingId} className="m-0 flex list-none flex-col gap-0.5 p-0">
        {links.map(({ href, label, Icon, exact, tone }) => {
          const active = pathname !== null && isActivePath(pathname, href, exact);
          const idle = tone === "warning" ? ITEM_WARNING : ITEM_IDLE;
          const iconIdle = tone === "warning" ? ICON_WARNING : ICON_IDLE;
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`${ITEM} ${active ? ITEM_ACTIVE : idle} ${FOCUS}`}
              >
                <Icon
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden
                  className={`shrink-0 ${active ? "text-brand-ink" : iconIdle}`}
                />
                <span className="min-w-0 truncate">{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Liens du site public, collés au bas de la nav. `mt-auto` s'annule de
 * lui-même quand le menu déborde : les liens restent atteignables au
 * défilement. Pas d'état actif : ces pages ne rendent pas de sidebar, et
 * `href="/"` matcherait tout.
 */
export function SidebarSiteLinks() {
  return (
    <div className="mt-auto pt-6">
      <SidebarNavGroup id="site" title="Site" links={[...SITE_LINKS]} pathname={null} />
    </div>
  );
}
