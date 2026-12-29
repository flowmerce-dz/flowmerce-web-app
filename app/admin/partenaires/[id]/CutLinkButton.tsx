"use client";

import { useState, useTransition } from "react";
import { Unplug } from "lucide-react";
import { cutLinkAction } from "../actions";

/** Libère une boutique associée frauduleusement (application publique seulement). */
export function CutLinkButton({ partnerId, linkId, store }: { partnerId: string; linkId: string; store: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function cut() {
    if (
      !window.confirm(
        `Couper la liaison de ${store} ? Son extension perd tout de suite l'accès au compte Flowmerce. La boutique pourra être reliée de nouveau, à ce compte ou à un autre.`,
      )
    ) {
      return;
    }
    setError(null);
    start(async () => {
      const r = await cutLinkAction(partnerId, linkId);
      if (r.error) setError(r.error);
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={cut}
        disabled={pending}
        aria-label={`Couper la liaison de ${store}`}
        className="inline-flex items-center gap-1.5 whitespace-nowrap bg-error-soft text-error border border-error-line px-3 py-1.5 rounded-lg text-xs font-medium hover:border-error disabled:opacity-50 transition-colors"
      >
        <Unplug className="w-3.5 h-3.5" />
        Couper la liaison
      </button>
      {error && (
        <p role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </>
  );
}
