// En-tête et pied communs aux sidebars vendeur et admin : logo et nom de
// l'espace, ligne de compte avec déconnexion. `SidebarLogo` sert aussi dans la
// barre du haut sur mobile (prop `brand` de <SidebarShell>).

import Link from "next/link";
import Image from "next/image";
import { SignOutButton } from "@/components/layout/SignOutButton";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

/** Logo Flowmerce cliquable (accueil du site). */
export function SidebarLogo() {
  return (
    <Link href="/" className={`inline-flex rounded-control ${FOCUS}`}>
      <Image src="/logos/logo-lockup.svg" alt="Flowmerce" width={124} height={24} priority />
    </Link>
  );
}

/** En-tête de la sidebar : logo, puis le nom de l'espace. */
export function SidebarHeader({ space }: { space: string }) {
  return (
    <div className="shrink-0 px-5 pb-2 pt-5">
      <SidebarLogo />
      <p className="mt-1.5 text-[12px] text-faint">{space}</p>
    </div>
  );
}

/** Pied de la sidebar : initiale, nom, email et bouton de déconnexion. */
export function SidebarAccount({
  name,
  email,
  fallbackInitial,
  afterSignOutUrl,
}: {
  name?: string | null;
  email?: string | null;
  fallbackInitial: string;
  /** Voir SignOutButton. */
  afterSignOutUrl?: string;
}) {
  const initial = name?.[0]?.toUpperCase() ?? fallbackInitial;
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-line py-3 pl-4 pr-2">
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[13px] font-bold text-brand-ink"
      >
        {initial}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold text-ink">{name}</span>
        <span className="block truncate text-[12px] text-body">{email}</span>
      </span>
      <SignOutButton compact afterSignOutUrl={afterSignOutUrl} />
    </div>
  );
}
