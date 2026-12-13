"use client";

import { signOut } from "next-auth/react";
import { LogOut } from "lucide-react";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

/**
 * `compact` : bouton icône (44px de cible), placé à droite de la ligne de
 * compte de la sidebar vendeur. Sinon, ligne pleine largeur avec libellé.
 */
export function SignOutButton({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return (
      <button
        type="button"
        onClick={() => signOut({ callbackUrl: "/" })}
        aria-label="Se déconnecter"
        title="Se déconnecter"
        className={`flex size-11 shrink-0 items-center justify-center rounded-control text-body transition-colors hover:bg-error-soft hover:text-error active:bg-error-line ${FOCUS}`}
      >
        <LogOut size={16} strokeWidth={1.75} aria-hidden />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => signOut({ callbackUrl: "/" })}
      className={`flex w-full items-center gap-2 rounded-control px-2 py-2 text-left text-[13px] font-medium text-body transition-colors hover:bg-error-soft hover:text-error ${FOCUS}`}
    >
      <LogOut size={15} strokeWidth={1.75} aria-hidden />
      Se déconnecter
    </button>
  );
}
