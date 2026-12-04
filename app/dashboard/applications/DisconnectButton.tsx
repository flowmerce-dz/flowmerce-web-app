"use client";

import { useState, useTransition } from "react";
import { Loader2, Unplug } from "lucide-react";
import { FOCUS } from "@/components/dashboard/ui";
import { disconnectAction } from "./actions";

export function DisconnectButton({ linkId, name }: { linkId: string; name: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");

  const onClick = () => {
    if (
      !confirm(
        `Déconnecter ${name} ? La plateforme ne pourra plus créer de liens de retour ni ouvrir votre tableau de bord, et les liens de retour déjà envoyés avec sa clé cesseront de fonctionner.`,
      )
    )
      return;
    setError("");
    startTransition(async () => {
      const res = await disconnectAction(linkId);
      if ("error" in res) setError(res.error);
    });
  };

  return (
    <div className="shrink-0 text-right">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        aria-label={`Déconnecter ${name}`}
        className={`inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-[12px] font-semibold text-error transition-colors hover:bg-error-soft disabled:opacity-50 ${FOCUS}`}
      >
        {pending ? (
          <Loader2 size={14} className="animate-spin" aria-hidden />
        ) : (
          <Unplug size={14} strokeWidth={1.75} aria-hidden />
        )}
        Déconnecter
      </button>
      {error && (
        <p role="alert" className="mt-1 text-[12px] font-medium text-error">
          {error}
        </p>
      )}
    </div>
  );
}
