import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";
import { getSessionServer } from "@/lib/getSession";
import { redirect } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { SignOutButton } from "@/components/layout/SignOutButton";
import { DashboardNav } from "@/components/layout/DashboardNav";
import { SidebarShell } from "@/components/layout/SidebarShell";
import { SessionProvider } from "next-auth/react";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { SIDEBAR_COOKIE } from "@/components/layout/sidebar-context";
import { LanguageSwitcher } from "@/components/i18n/LanguageSwitcher";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

// Espace privé : jamais indexé, même si la redirection vers la connexion
// venait à disparaître.
export const metadata: Metadata = { robots: NOINDEX };

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");

  const user = session.user;
  const initial = user?.name?.[0]?.toUpperCase() ?? "V";
  const t = await getTranslations("shell");
  const collapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";

  const sidebar = (
    <>
      <div className="border-b border-line px-5 pb-4 pt-5 collapsed:px-2">
        <Link href="/" className={`inline-flex rounded-control collapsed:hidden ${FOCUS}`}>
          <Image
            src="/logos/logo-lockup.svg"
            alt="Flowmerce"
            width={132}
            height={26}
            priority
          />
        </Link>
        {/* Menu réduit : le symbole seul, centré. */}
        <Link href="/" className={`hidden rounded-control collapsed:flex collapsed:justify-center ${FOCUS}`}>
          <Image src="/logos/logo-mark.svg" alt="Flowmerce" width={26} height={26} />
        </Link>
        <p className="mt-2 text-[11px] text-faint collapsed:sr-only">{t("vendorSpace")}</p>
      </div>

      <DashboardNav isAdmin={user?.role === "ADMIN"} />

      <div className="mt-auto border-t border-line px-4 py-3 collapsed:px-2">
        {/* Sélecteur de langue : nom complet, ou drapeau seul en menu réduit.
            Sous md, il est aussi dans la barre du haut. */}
        <div className="mb-3 collapsed:flex collapsed:justify-center">
          <LanguageSwitcher side="top" className="collapsed:hidden" />
          <LanguageSwitcher side="top" variant="compact" className="hidden collapsed:block" />
        </div>
        <div className="mb-3 flex items-center gap-2.5 collapsed:justify-center">
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-on-brand"
          >
            {initial}
          </span>
          <span className="min-w-0 flex-1 collapsed:sr-only">
            <span className="block truncate text-[13px] font-semibold leading-none text-ink">
              {user?.name}
            </span>
            <span className="mt-1 block truncate text-[11px] leading-none text-body">
              {user?.email}
            </span>
          </span>
        </div>
        <SignOutButton />
      </div>
    </>
  );

  return (
    <SessionProvider session={session}>
      <SidebarShell
        sidebar={sidebar}
        defaultCollapsed={collapsed}
        mobileBar={<LanguageSwitcher variant="compact" align="end" />}
      >
        {children}
      </SidebarShell>
    </SessionProvider>
  );
}
