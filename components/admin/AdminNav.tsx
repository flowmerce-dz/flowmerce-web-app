"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ClipboardList, Store, LayoutDashboard, FileWarning, ListTodo, Plug } from "lucide-react";
import { SITE_LINKS } from "@/components/layout/siteLinks";

const adminLinks = [
  {
    href: "/admin/waitlist",
    label: "Liste d’attente",
    sublabel: "Demandes & comptes",
    Icon: ListTodo,
  },
  {
    href: "/admin/vendors",
    label: "Inscriptions",
    sublabel: "Demandes & documents",
    Icon: ClipboardList,
  },
  {
    href: "/admin/clients",
    label: "Boutiques",
    sublabel: "Vendeurs approuvés",
    Icon: Store,
  },
  {
    href: "/admin/claims",
    label: "Réclamations",
    sublabel: "Données ML & vendeurs",
    Icon: FileWarning,
  },
  {
    href: "/admin/partenaires",
    label: "Partenaires",
    sublabel: "Plateformes connectées",
    Icon: Plug,
  },
];

export function AdminNav() {
  const pathname = usePathname();

  return (
    <nav className="flex-1 px-3 py-4 flex flex-col gap-0.5 overflow-y-auto">
      <p className="text-xs font-semibold text-muted px-3 mb-1.5">
        Gestion
      </p>

      {adminLinks.map(({ href, label, sublabel, Icon }) => {
        const active = pathname === href || pathname.startsWith(href + "/");
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors group active:bg-paper-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
              active
                ? "bg-accent/8 text-accent"
                : "text-ink-2 hover:bg-paper-2 hover:text-ink"
            }`}
          >
            <Icon
              size={16}
              strokeWidth={1.75}
              aria-hidden
              className={`shrink-0 ${active ? "text-accent" : "text-muted group-hover:text-ink-2"}`}
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-none">
                {label}
              </p>
              <p className="text-xs text-muted mt-0.5 leading-none">{sublabel}</p>
            </div>
          </Link>
        );
      })}

      <div className="my-2 border-t border-rule" />

      <Link
        href="/dashboard"
        className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-ink-2 hover:bg-paper-2 hover:text-ink active:bg-paper-3 transition-colors group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        <LayoutDashboard size={16} strokeWidth={1.75} aria-hidden className="shrink-0 text-muted group-hover:text-ink-2" />
        Espace vendeur
      </Link>

      {/* `mt-auto` pousse le bloc au bas de la nav ; la marge s'annule d'elle-même
          si le menu déborde, donc les liens restent atteignables au défilement.
          Pas d'état actif : ces pages ne rendent pas le sidebar. */}
      <div className="mt-auto pt-3 border-t border-rule flex flex-col gap-0.5">
        <p className="text-xs font-semibold text-muted px-3 mb-1.5">
          Site
        </p>

        {SITE_LINKS.map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={href}
            className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-ink-2 hover:bg-paper-2 hover:text-ink active:bg-paper-3 transition-colors group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            <Icon size={16} strokeWidth={1.75} aria-hidden className="shrink-0 text-muted group-hover:text-ink-2" />
            <span className="min-w-0 truncate">{label}</span>
          </Link>
        ))}
      </div>
    </nav>
  );
}
