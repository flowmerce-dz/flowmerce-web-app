"use client";

import { useState, useTransition } from "react";
import { Check, Ban } from "lucide-react";
import { setPartnerStatusAction } from "./actions";

type Props = {
  partnerId: string;
  status: "PENDING" | "APPROVED" | "SUSPENDED";
};

export function PartnerControls({ partnerId, status }: Props) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function setStatus(next: "APPROVED" | "SUSPENDED") {
    if (
      next === "SUSPENDED" &&
      !window.confirm("Suspendre cette connexion ? Ses clés, tickets et sessions seront refusés immédiatement.")
    ) {
      return;
    }
    setError(null);
    start(async () => {
      const r = await setPartnerStatusAction(partnerId, next);
      if (r.error) setError(r.error);
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {status !== "APPROVED" && (
          <button
            type="button"
            onClick={() => setStatus("APPROVED")}
            disabled={pending}
            className="inline-flex items-center gap-1.5 bg-success text-on-brand px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-success-hover disabled:opacity-50 transition-colors"
          >
            <Check className="w-3.5 h-3.5" />
            {status === "SUSPENDED" ? "Réactiver" : "Valider"}
          </button>
        )}
        {status !== "SUSPENDED" && (
          <button
            type="button"
            onClick={() => setStatus("SUSPENDED")}
            disabled={pending}
            className="inline-flex items-center gap-1.5 bg-error-soft text-error border border-error-line px-3 py-1.5 rounded-lg text-xs font-medium hover:border-error disabled:opacity-50 transition-colors"
          >
            <Ban className="w-3.5 h-3.5" />
            Suspendre
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-error bg-error-soft border border-error-line rounded-lg px-3 py-2">
          {error}
        </p>
      )}
    </div>
  );
}
