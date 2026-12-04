"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { BarChart3, Bell, FileText, Inbox, Key, LayoutDashboard, ShieldCheck, Users } from "lucide-react";
import { SITE_LINKS } from "@/components/layout/siteLinks";
import { SidebarTooltip } from "@/components/layout/SidebarTooltip";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

// `key` : clé de traduction sous `shell.links`.
const NAV_LINKS = [
  { href: "/dashboard", key: "dashboard", Icon: LayoutDashboard, exact: true },
  { href: "/dashboard/return-policy", key: "returnPolicy", Icon: FileText, exact: false },
  { href: "/dashboard/api-keys", key: "apiKeys", Icon: Key, exact: false },
  { href: "/dashboard/claims", key: "claims", Icon: Inbox, exact: false },
  { href: "/dashboard/customers", key: "customers", Icon: Users, exact: false },
  { href: "/dashboard/analytics/products", key: "products", Icon: BarChart3, exact: false },
  { href: "/dashboard/notifications", key: "notifications", Icon: Bell, exact: false },
] as const;

// Menu réduit (`collapsed:`, écran large) : icône centrée, libellés masqués
// visuellement mais toujours lus (`sr-only`), nom affiché en infobulle.
const ITEM = `group flex items-center gap-2.5 rounded-control px-3 py-2 transition-colors collapsed:justify-center collapsed:px-0 ${FOCUS}`;
const ICON_BOX = "flex size-5 shrink-0 items-center justify-center transition-colors";
const SECTION_TITLE = "px-3 text-[12px] font-medium text-faint collapsed:sr-only";

export function DashboardNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  const t = useTranslations("shell");

  const isActive = (href: string, exact: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");

  return (
    <nav aria-label={t("mainNav")} className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-4 collapsed:px-2">
      <p className={`mb-2 ${SECTION_TITLE}`}>{t("menu")}</p>

      {NAV_LINKS.map(({ href, key, Icon, exact }) => {
        const active = isActive(href, exact);
        const label = t(`links.${key}.label`);
        return (
          <SidebarTooltip key={href} label={label}>
            <Link
              href={href}
              aria-current={active ? "page" : undefined}
              className={`${ITEM} ${
                active ? "bg-brand-soft text-brand-ink" : "text-body hover:bg-page hover:text-ink active:bg-line"
              }`}
            >
              <span
                aria-hidden
                className={`${ICON_BOX} ${active ? "text-brand-ink" : "text-faint group-hover:text-body"}`}
              >
                <Icon size={15} strokeWidth={1.75} />
              </span>
              <span className="min-w-0 collapsed:sr-only">
                <span
                  className={`block text-[13px] leading-none ${active ? "font-semibold" : "font-medium"}`}
                >
                  {label}
                </span>
                <span className="mt-1 block text-[11px] leading-none text-faint">
                  {t(`links.${key}.hint`)}
                </span>
              </span>
            </Link>
          </SidebarTooltip>
        );
      })}

      {isAdmin && (
        <>
          <div className="my-2 border-t border-line" />
          <SidebarTooltip label={t("adminPanel")}>
            <Link
              href="/admin/vendors"
              className={`${ITEM} text-body hover:bg-warning-soft hover:text-warning active:bg-warning-line`}
            >
              <span aria-hidden className={`${ICON_BOX} text-faint group-hover:text-warning`}>
                <ShieldCheck size={15} strokeWidth={1.75} />
              </span>
              <span className="min-w-0 collapsed:sr-only">
                <span className="block text-[13px] font-medium leading-none">{t("adminPanel")}</span>
                <span className="mt-1 block text-[11px] leading-none text-faint">
                  {t("adminPanelHint")}
                </span>
              </span>
            </Link>
          </SidebarTooltip>
        </>
      )}

      {/* `mt-auto` colle la section au bas de la nav quand le menu est plus court
          que la colonne ; la marge s'annule d'elle-même dès que ça déborde, donc
          les liens restent atteignables au défilement. Pas d'état actif : ces
          pages ne rendent pas le sidebar, et `href="/"` matcherait tout. */}
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-3">
        <p className={`mb-1 ${SECTION_TITLE}`}>{t("site")}</p>

        {SITE_LINKS.map(({ href, key, Icon }) => (
          <SidebarTooltip key={href} label={t(key)}>
            <Link
              href={href}
              className={`${ITEM} text-body hover:bg-page hover:text-ink active:bg-line`}
            >
              <span aria-hidden className={`${ICON_BOX} text-faint group-hover:text-body`}>
                <Icon size={15} strokeWidth={1.75} />
              </span>
              <span className="min-w-0 truncate text-[13px] font-medium leading-none collapsed:sr-only">
                {t(key)}
              </span>
            </Link>
          </SidebarTooltip>
        ))}
      </div>
    </nav>
  );
}
