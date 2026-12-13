"use client";

import { signOut } from "next-auth/react";
import { LogOut } from "lucide-react";

/**
 * `afterSignOutUrl` : destination calculée côté serveur (site du partenaire
 * d'une session ouverte par une plateforme). Sans elle, comportement habituel.
 */
export function SignOutButton({ afterSignOutUrl }: { afterSignOutUrl?: string } = {}) {
  const handleSignOut = async () => {
    if (!afterSignOutUrl) {
      await signOut({ callbackUrl: "/" });
      return;
    }
    // Une URL externe n'est pas une callbackUrl NextAuth : on ferme la session,
    // puis on navigue nous-mêmes.
    await signOut({ redirect: false });
    window.location.assign(afterSignOutUrl);
  };

  return (
    <button
      type="button"
      onClick={handleSignOut}
      className="flex w-full items-center gap-2 rounded-control px-2 py-2 text-left text-[13px] font-medium text-body transition-colors hover:bg-error-soft hover:text-error focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
    >
      <LogOut size={15} strokeWidth={1.75} aria-hidden />
      Se déconnecter
    </button>
  );
}
