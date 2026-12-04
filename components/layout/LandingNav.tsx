"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { signOut } from "next-auth/react";
import { ChevronDown, LayoutDashboard, Menu, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { LanguageSwitcher } from "@/components/i18n/LanguageSwitcher";

/** Ce que la nav a besoin de connaître de la session. Volontairement minimal :
 *  la nav est rendue sur des pages publiques, on n'y fait transiter ni rôle
 *  ni identifiant vendeur. */
export type NavUser = {
  name?: string | null;
  email?: string | null;
};

/** « Salim Fardeheb » → « SF ». Repli sur l'email, puis sur « ? ». */
function initials(user: NavUser): string {
  const source = user.name?.trim() || user.email?.trim() || "";
  if (!source) return "?";
  const parts = source.split(/[\s.@_-]+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((p) => p[0]);
  return letters.join("").toUpperCase() || "?";
}

// `key` : clé de traduction sous `site.nav`.
const ACCOUNT_LINKS = [
  { key: "dashboard", href: "/dashboard" },
  { key: "claims", href: "/dashboard/claims" },
  { key: "returnPolicy", href: "/dashboard/return-policy" },
  { key: "apiKeys", href: "/dashboard/api-keys" },
] as const;

// Anneau de focus partagé : aucun élément interactif de la landing n'en sort.
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const NAV_LINK = `text-sm text-ink-2 hover:text-ink transition-colors duration-(--dur-short) rounded-control ${FOCUS}`;

const DRAWER_LINK = `block px-3 py-3 text-md text-ink-2 hover:bg-paper-2 hover:text-ink rounded-control transition-colors no-underline ${FOCUS}`;

// « Se connecter » sort du lot des liens de navigation : c'est une action de
// compte, pas une destination du site. Contour discret pour la distinguer sans
// concurrencer le bouton principal, qui reste le seul en aplat de marque.
const NAV_BTN_GHOST = `inline-flex items-center h-11 text-sm font-semibold text-ink bg-paper border border-rule px-4 rounded-control hover:border-edge active:translate-y-px transition-[border-color,transform] duration-(--dur-short) whitespace-nowrap ${FOCUS}`;

const NAV_BTN_PRIMARY = `inline-flex items-center h-11 bg-accent text-accent-ink text-sm font-semibold px-4 rounded-control hover:bg-accent-hover active:translate-y-px transition-[background-color,transform] duration-(--dur-short) whitespace-nowrap ${FOCUS}`;

function LogoLockup({ compact = false }: { compact?: boolean }) {
  return (
    <Image
      src="/logos/logo-lockup.svg"
      alt="Flowmerce"
      // Ratio du SVG : 320x64, soit 5:1. Toute taille doit le respecter.
      width={compact ? 150 : 180}
      height={compact ? 30 : 36}
      priority={!compact}
      // Sous 40rem le logo passe à 140 px : la rangée logo, bouton et menu
      // tient dans 375 px sans déborder.
      className={compact ? "h-auto w-[150px]" : "h-auto w-[140px] sm:w-[180px]"}
    />
  );
}

/** Avatar + menu de compte. Rendu uniquement quand une session existe. */
function AccountMenu({ user }: { user: NavUser }) {
  const t = useTranslations("site.nav");
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  // Fermeture au clic extérieur et à Échap : un menu qui reste ouvert derrière
  // le reste de la page est un piège au clavier comme à la souris.
  useEffect(() => {
    if (!open) return;
    function onPointer(e: MouseEvent) {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("accountOf", { name: user.name || user.email || t("theUser") })}
        className={`flex items-center gap-2 rounded-control border border-rule bg-paper py-1.5 ps-1.5 pe-2.5 transition-colors hover:border-edge ${FOCUS}`}
      >
        <span
          aria-hidden
          className="flex size-7 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-ink"
        >
          {initials(user)}
        </span>
        <ChevronDown
          size={15}
          strokeWidth={2}
          aria-hidden
          className={`text-ink-2 transition-transform duration-(--dur-short) ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t("accountMenu")}
          className="absolute end-0 top-full z-50 mt-2 w-60 overflow-hidden rounded-card border border-rule bg-paper shadow-card"
        >
          <div className="border-b border-rule px-4 py-3">
            {user.name && (
              <p className="truncate text-sm font-semibold text-ink">{user.name}</p>
            )}
            {user.email && (
              <p className="truncate text-sm text-ink-2">{user.email}</p>
            )}
          </div>

          <div className="p-1.5">
            {ACCOUNT_LINKS.map((l, i) => (
              <Link
                key={l.href}
                href={l.href}
                role="menuitem"
                onClick={() => setOpen(false)}
                className={`flex items-center gap-2 rounded-control px-2.5 py-2 text-sm text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink ${FOCUS}`}
              >
                {i === 0 && <LayoutDashboard size={15} strokeWidth={1.75} aria-hidden />}
                <span className={i === 0 ? "" : "ps-5.75"}>{t(l.key)}</span>
              </Link>
            ))}
          </div>

          <div className="border-t border-rule p-1.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => signOut({ callbackUrl: "/" })}
              className={`w-full rounded-control px-2.5 py-2 text-start text-sm text-ink-2 transition-colors hover:bg-paper-2 hover:text-error ${FOCUS}`}
            >
              {t("signOut")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// La nav complète demande environ 950 px : elle s’affiche à partir de lg
// (1024 px). En dessous, le logo, le bouton liste d’attente et le menu ; sous
// 380 px le bouton passe dans le tiroir pour que la rangée tienne en 320 px.
export function LandingNav({ user = null }: { user?: NavUser | null }) {
  const t = useTranslations("site.nav");
  const [open, setOpen] = useState(false);

  return (
    <>
      <nav className="fixed top-0 inset-x-0 z-50 h-(--nav-height) bg-paper border-b border-rule">
        <div className="frame h-full flex items-center justify-between gap-6">

          <Link href="/" className={`flex items-center shrink-0 no-underline rounded-control ${FOCUS}`}>
            <LogoLockup />
          </Link>

          <div className="hidden lg:flex items-center gap-7 shrink-0">
            <Link href="/" className={NAV_LINK}>
              {t("home")}
            </Link>
            {/* Ancres préfixées par « / » : depuis /contact ou /docs, un simple
                « #tarifs » ne pointerait sur rien. */}
            <Link href="/#tarifs" className={NAV_LINK}>
              {t("pricing")}
            </Link>
            <Link href="/docs" className={NAV_LINK}>
              {t("docs")}
            </Link>
            <Link href="/contact" className={NAV_LINK}>
              {t("contact")}
            </Link>

            {/* Sépare les destinations du site des actions de compte. */}
            <span aria-hidden className="h-5 w-px bg-rule" />

            <div className="flex items-center gap-2">
              <LanguageSwitcher variant="compact" align="end" />
              {user ? (
                <AccountMenu user={user} />
              ) : (
                <>
                  <Link href="/auth/login" className={NAV_BTN_GHOST}>
                    {t("signIn")}
                  </Link>
                  <Link href="/liste-attente" className={NAV_BTN_PRIMARY}>
                    {t("joinWaitlist")}
                  </Link>
                </>
              )}
            </div>
          </div>

          <div className="flex lg:hidden items-center gap-2 min-w-0">
            {user ? (
              <Link
                href="/dashboard"
                aria-label={t("dashboard")}
                className={`flex size-11 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-ink ${FOCUS}`}
              >
                {initials(user)}
              </Link>
            ) : (
              <Link
                href="/liste-attente"
                className={`max-[379px]:hidden inline-flex items-center h-11 bg-accent text-accent-ink text-sm font-semibold px-3.5 rounded-control hover:bg-accent-hover active:translate-y-px transition-[background-color,transform] duration-(--dur-short) whitespace-nowrap ${FOCUS}`}
              >
                {t("waitlistShort")}
              </Link>
            )}
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label={t("openMenu")}
              aria-expanded={open}
              aria-controls="landing-drawer"
              className={`size-11 flex items-center justify-center rounded-control border border-rule bg-paper text-ink-2 hover:bg-paper-2 transition-colors ${FOCUS}`}
            >
              <Menu size={20} strokeWidth={1.75} />
            </button>
          </div>

        </div>
      </nav>

      {open && (
        <div
          className="fixed inset-0 z-40 bg-ink/30 lg:hidden"
          onClick={() => setOpen(false)}
        />
      )}

      <div
        id="landing-drawer"
        inert={!open}
        className={`fixed top-0 end-0 z-50 h-full w-72 max-w-full bg-paper border-s border-rule flex flex-col transition-[opacity,visibility] duration-(--dur-short) ease-out lg:hidden ${
          open ? "opacity-100 visible" : "opacity-0 invisible pointer-events-none"
        }`}
      >
        <div className="flex items-center justify-between px-5 h-(--nav-height) border-b border-rule shrink-0">
          <LogoLockup compact />
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t("closeMenu")}
            className={`size-11 flex items-center justify-center rounded-control text-ink-2 hover:bg-paper-2 transition-colors ${FOCUS}`}
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <div className="flex flex-col px-4 py-3 gap-0.5 flex-1">
          <Link href="/" onClick={() => setOpen(false)} className={DRAWER_LINK}>
            {t("home")}
          </Link>
          <Link href="/#etapes" onClick={() => setOpen(false)} className={DRAWER_LINK}>
            {t("howItWorks")}
          </Link>
          <Link href="/#plateforme" onClick={() => setOpen(false)} className={DRAWER_LINK}>
            {t("platform")}
          </Link>
          <Link href="/#tarifs" onClick={() => setOpen(false)} className={DRAWER_LINK}>
            {t("pricing")}
          </Link>
          <Link href="/docs" onClick={() => setOpen(false)} className={DRAWER_LINK}>
            {t("docs")}
          </Link>
          <Link href="/contact" onClick={() => setOpen(false)} className={DRAWER_LINK}>
            {t("contact")}
          </Link>
        </div>

        {/* Sous lg, le sélecteur de langue n'est que dans le tiroir : la rangée
            logo, bouton et menu doit tenir en 320 px. */}
        <div className="px-5 pb-3">
          <LanguageSwitcher side="top" />
        </div>

        <div className="px-4 pb-8 pt-4 flex flex-col gap-2 border-t border-rule shrink-0">
          {user ? (
            <>
              <div className="flex items-center gap-3 px-1 pb-2">
                <span
                  aria-hidden
                  className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-ink"
                >
                  {initials(user)}
                </span>
                <span className="min-w-0">
                  {user.name && (
                    <span className="block truncate text-sm font-semibold text-ink">
                      {user.name}
                    </span>
                  )}
                  {user.email && (
                    <span className="block truncate text-sm text-ink-2">{user.email}</span>
                  )}
                </span>
              </div>
              <Link
                href="/dashboard"
                onClick={() => setOpen(false)}
                className={`w-full inline-flex items-center justify-center h-12 bg-accent text-accent-ink text-md font-semibold px-4 rounded-control hover:bg-accent-hover active:translate-y-px transition-[background-color,transform] duration-(--dur-short) ${FOCUS}`}
              >
                {t("dashboard")}
              </Link>
              <button
                type="button"
                onClick={() => signOut({ callbackUrl: "/" })}
                className={`w-full h-12 text-md text-ink-2 hover:text-error hover:bg-paper-2 px-4 rounded-control transition-colors text-center border border-rule ${FOCUS}`}
              >
                {t("signOut")}
              </button>
            </>
          ) : (
            <>
              <Link
                href="/liste-attente"
                onClick={() => setOpen(false)}
                className={`w-full inline-flex items-center justify-center h-12 bg-accent text-accent-ink text-md font-semibold px-4 rounded-control hover:bg-accent-hover active:translate-y-px transition-[background-color,transform] duration-(--dur-short) ${FOCUS}`}
              >
                {t("joinWaitlist")}
              </Link>
              <Link
                href="/auth/login"
                onClick={() => setOpen(false)}
                className={`w-full inline-flex items-center justify-center h-12 text-md text-ink-2 hover:text-ink hover:bg-paper-2 px-4 rounded-control transition-colors text-center border border-rule ${FOCUS}`}
              >
                {t("signIn")}
              </Link>
            </>
          )}
        </div>
      </div>
    </>
  );
}
