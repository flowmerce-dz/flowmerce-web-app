import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";
import { getSessionServer } from "@/lib/getSession";
import { redirect } from "next/navigation";
import { VendorSidebar } from "@/components/layout/VendorSidebar";
import { SidebarLogo } from "@/components/layout/SidebarChrome";
import { SidebarShell } from "@/components/layout/SidebarShell";
import { SessionProvider } from "next-auth/react";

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

  return (
    <SessionProvider session={session}>
      <SidebarShell sidebar={<VendorSidebar user={session.user} />} brand={<SidebarLogo />}>{children}</SidebarShell>
    </SessionProvider>
  );
}
