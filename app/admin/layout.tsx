import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";
import { getSessionServer } from "@/lib/getSession";
import { redirect } from "next/navigation";
import { AdminNav } from "@/components/admin/AdminNav";
import { SidebarShell } from "@/components/layout/SidebarShell";
import { SidebarAccount, SidebarHeader, SidebarLogo } from "@/components/layout/SidebarChrome";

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
      <SidebarHeader space="Administration" />
      <AdminNav />
      <SidebarAccount name={user?.name} email={user?.email} fallbackInitial="A" />
    </>
  );

  return (
    <SidebarShell sidebar={sidebar} brand={<SidebarLogo />}>
      {children}
    </SidebarShell>
  );
}
