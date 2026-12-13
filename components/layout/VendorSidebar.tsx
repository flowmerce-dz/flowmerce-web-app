// Contenu de la sidebar de l'espace vendeur : marque, navigation, compte.
// Rendu par app/dashboard/layout.tsx dans <SidebarShell>.

import Link from "next/link";
import Image from "next/image";
import { SignOutButton } from "@/components/layout/SignOutButton";
import { DashboardNav } from "@/components/layout/DashboardNav";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

/** Logo Flowmerce cliquable : en-tête de la sidebar et barre mobile. */
export function VendorBrand() {
  return (
    <Link href="/" className={`inline-flex rounded-control ${FOCUS}`}>
      <Image src="/logos/logo-lockup.svg" alt="Flowmerce" width={124} height={24} priority />
    </Link>
  );
}

export function VendorSidebar({
  user,
}: {
  user: { name?: string | null; email?: string | null; role?: string | null } | undefined;
}) {
  const initial = user?.name?.[0]?.toUpperCase() ?? "V";

  return (
    <>
      <div className="shrink-0 px-5 pb-2 pt-5">
        <VendorBrand />
        <p className="mt-1.5 text-[12px] text-faint">Espace vendeur</p>
      </div>

      <DashboardNav isAdmin={user?.role === "ADMIN"} />

      <div className="flex shrink-0 items-center gap-2 border-t border-line py-3 pl-4 pr-2">
        <span
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[13px] font-bold text-brand-ink"
        >
          {initial}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold text-ink">{user?.name}</span>
          <span className="block truncate text-[12px] text-body">{user?.email}</span>
        </span>
        <SignOutButton compact />
      </div>
    </>
  );
}
