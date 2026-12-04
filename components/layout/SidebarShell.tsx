"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft, Menu, X } from "lucide-react";
import { SIDEBAR_COOKIE, SidebarContext } from "./sidebar-context";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

export function SidebarShell({
  sidebar,
  children,
  defaultCollapsed = false,
  mobileBar,
}: {
  sidebar: React.ReactNode;
  children: React.ReactNode;
  /** Lu côté serveur dans le cookie `fm_sidebar` : pas de saut à l'affichage. */
  defaultCollapsed?: boolean;
  /** Contenu ajouté à la barre du haut sous md (ex. sélecteur de langue). */
  mobileBar?: React.ReactNode;
}) {
  const t = useTranslations("shell");
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);

  // Le tiroir fermé est translaté hors écran mais reste tabulable. On le neutralise
  // avec `inert`, et uniquement sous md.
  //
  // Surtout pas via `invisible` / `md:visible` : `visibility: hidden` conserve la
  // boîte de l'élément en masquant son contenu, donc la moindre feuille de style
  // périmée produit une colonne de 16rem parfaitement vide sur grand écran.
  // `inert` ne touche pas à l'affichage : il ne peut pas faire disparaître
  // le sidebar, quoi qu'il arrive au CSS.
  const [isCompact, setIsCompact] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767.98px)");
    const sync = () => setIsCompact(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    // Préférence d'affichage, sans donnée sensible : lisible par le serveur
    // au prochain rendu pour éviter que le menu ne « saute ».
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
  };

  // Le repli ne concerne que l'écran large : sous md, le tiroir s'ouvre en entier.
  const effectiveCollapsed = collapsed && !isCompact;

  return (
    <SidebarContext.Provider value={{ collapsed: effectiveCollapsed }}>
      {/* `h-dvh` + `overflow-hidden` : la coquille occupe exactement la hauteur de
          l'écran et ne défile pas. Le sidebar, étiré par le flex, fait donc
          toujours la hauteur de la fenêtre, et seul le contenu principal défile.
          `data-sidebar-collapsed` pilote la variante `collapsed:` (globals.css),
          active à partir de md uniquement. */}
      <div
        data-sidebar-collapsed={collapsed ? "true" : "false"}
        className="flex h-dvh overflow-hidden bg-page text-ink font-sans"
      >
        {open && (
          <div
            className="fixed inset-0 z-40 bg-ink/30 md:hidden"
            onClick={() => setOpen(false)}
          />
        )}

        <aside
          id="dashboard-sidebar"
          inert={isCompact && !open ? true : undefined}
          className={`fixed md:relative inset-y-0 start-0 z-50 flex w-64 shrink-0 flex-col border-e border-line bg-surface transition-[transform,width] duration-200 motion-reduce:transition-none collapsed:w-[4.5rem] ${
            open
              ? "translate-x-0"
              : "-translate-x-full rtl:translate-x-full md:translate-x-0 md:rtl:translate-x-0"
          }`}
        >
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t("closeMenu")}
            className={`absolute end-3 top-3 rounded-control p-1.5 text-body transition-colors hover:bg-brand-soft hover:text-ink active:bg-brand-soft/70 disabled:cursor-not-allowed disabled:opacity-55 md:hidden ${FOCUS}`}
          >
            <X size={18} aria-hidden />
          </button>

          {/* Poignée de repli, à cheval sur la bordure : visible dans les deux
              états sans prendre de place dans le menu. */}
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? t("expandMenu") : t("collapseMenu")}
            aria-expanded={!collapsed}
            aria-controls="dashboard-sidebar"
            title={collapsed ? t("expandMenu") : t("collapseMenu")}
            className={`absolute -end-3 top-[1.375rem] z-10 hidden size-6 items-center justify-center rounded-full border border-line bg-surface text-body shadow-sm shadow-ink/10 transition-colors hover:bg-brand-soft hover:text-brand-ink md:flex ${FOCUS}`}
          >
            <ChevronLeft
              size={14}
              aria-hidden
              className={`transition-transform duration-200 motion-reduce:transition-none ${
                collapsed ? "rotate-180 rtl:rotate-0" : "rtl:rotate-180"
              }`}
            />
          </button>
          {sidebar}
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="sticky top-0 z-30 flex items-center gap-3 border-b border-line bg-surface px-4 py-3 md:hidden">
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label={t("openMenu")}
              aria-expanded={open}
              aria-controls="dashboard-sidebar"
              className={`rounded-control p-1.5 text-body transition-colors hover:bg-brand-soft hover:text-ink active:bg-brand-soft/70 disabled:cursor-not-allowed disabled:opacity-55 ${FOCUS}`}
            >
              <Menu size={20} aria-hidden />
            </button>
            {mobileBar && <div className="ms-auto">{mobileBar}</div>}
          </div>

          {/* `min-h-0` est indispensable : un élément flex garde `min-height: auto`
              par défaut, donc `flex-1` seul le laisse grandir à la hauteur de son
              contenu au lieu de défiler. Combiné à l'`overflow-hidden` de la
              coquille, le débordement devenait invisible et inatteignable. */}
          <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
        </div>
      </div>
    </SidebarContext.Provider>
  );
}
