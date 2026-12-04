"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ClipboardList, Store, LayoutDashboard, FileWarning, ListTodo } from "lucide-react";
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
];

export function AdminNav() {
  const pathname = usePathname();

  return (
    <nav className="flex-1 px-3 py-4 flex flex-col gap-0.5 overflow-y-auto">
      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-3 mb-1.5">
        Gestion
      </p>

      {adminLinks.map(({ href, label, sublabel, Icon }) => {
        const active = pathname === href || pathname.startsWith(href + "/");
        return (
          <Link
            key={href}
            href={href}
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors group ${
              active
                ? "bg-orange-50 text-orange-700"
                : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"
            }`}
          >
            <div
              className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                active ? "bg-orange-100" : "bg-gray-100 group-hover:bg-gray-200"
              }`}
            >
              <Icon
                size={13}
                className={active ? "text-orange-600" : "text-gray-500"}
              />
            </div>
            <div className="min-w-0">
              <p className={`text-sm leading-none ${active ? "font-semibold" : "font-medium"}`}>
                {label}
              </p>
              <p className="text-xs text-gray-400 mt-0.5 leading-none">{sublabel}</p>
            </div>
            {active && (
              <div className="ml-auto w-1.5 h-1.5 rounded-full bg-orange-500 shrink-0" />
            )}
          </Link>
        );
      })}

      <div className="my-2 border-t border-gray-100" />

      <Link
        href="/dashboard"
        className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-500 hover:bg-gray-50 hover:text-gray-700 transition-colors group"
      >
        <div className="w-6 h-6 rounded-md bg-gray-100 group-hover:bg-gray-200 flex items-center justify-center shrink-0">
          <LayoutDashboard size={13} className="text-gray-400" />
        </div>
        Espace vendeur
      </Link>

      {/* `mt-auto` pousse le bloc au bas de la nav ; la marge s'annule d'elle-même
          si le menu déborde, donc les liens restent atteignables au défilement.
          Pas d'état actif : ces pages ne rendent pas le sidebar. */}
      <div className="mt-auto pt-3 border-t border-gray-100 flex flex-col gap-0.5">
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-3 mb-1.5">
          Site
        </p>

        {SITE_LINKS.map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={href}
            className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-500 hover:bg-gray-50 hover:text-gray-700 transition-colors group"
          >
            <div className="w-6 h-6 rounded-md bg-gray-100 group-hover:bg-gray-200 flex items-center justify-center shrink-0">
              <Icon size={13} className="text-gray-400" />
            </div>
            <span className="min-w-0 truncate">{label}</span>
          </Link>
        ))}
      </div>
    </nav>
  );
}
