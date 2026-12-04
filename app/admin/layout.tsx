import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";
import { getSessionServer } from "@/lib/getSession";
import { redirect } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { SignOutButton } from "@/components/layout/SignOutButton";
import { AdminNav } from "@/components/admin/AdminNav";
import { SidebarShell } from "@/components/layout/SidebarShell";
import { cookies } from "next/headers";
import { SIDEBAR_COOKIE } from "@/components/layout/sidebar-context";

// Espace privé : jamais indexé, même si la redirection vers la connexion
// venait à disparaître.
export const metadata: Metadata = { robots: NOINDEX };

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");

  const user = session.user;
  if (user?.role !== "ADMIN") redirect("/dashboard");

  const sidebar = (
    <>
      {/* Logo */}
      <div className="px-5 pt-5 pb-4 border-b border-rule collapsed:px-2">
        <Link href="/" className="block rounded-md collapsed:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
          <Image
            src="/logos/logo-lockup.svg"
            alt="Flowmerce"
            width={140}
            height={28}
            priority
          />
        </Link>
        {/* Menu réduit : le symbole seul, centré. */}
        <Link href="/" className="hidden rounded-md collapsed:flex collapsed:justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
          <Image src="/logos/logo-mark.svg" alt="Flowmerce" width={28} height={28} />
        </Link>
        <p className="mt-2 text-sm text-muted collapsed:sr-only">Administration</p>
      </div>

      {/* Nav */}
      <AdminNav />

      {/* User */}
      <div className="px-4 py-3 border-t border-rule mt-auto collapsed:px-2">
        <div className="flex items-center gap-2.5 mb-3 collapsed:justify-center">
          <div className="w-7 h-7 bg-accent/15 rounded-full flex items-center justify-center text-xs font-semibold text-accent shrink-0">
            {user?.name?.[0]?.toUpperCase() ?? "A"}
          </div>
          <div className="flex-1 min-w-0 collapsed:sr-only">
            <p className="text-xs font-semibold text-ink truncate leading-none">
              {user?.name}
            </p>
            <p className="text-xs text-muted truncate mt-0.5 leading-none">
              {user?.email}
            </p>
          </div>
        </div>
        <SignOutButton />
      </div>
    </>
  );

  const collapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";

  // L'admin n'est pas traduit : proxy.ts le garde en français (et donc de
  // gauche à droite), quelle que soit la langue choisie ailleurs.
  return (
    <SidebarShell sidebar={sidebar} defaultCollapsed={collapsed}>
      {children}
    </SidebarShell>
  );
}
