"use client";

import { useState, useTransition } from "react";
import { Check, Ban, Send } from "lucide-react";
import { setPartnerStatusAction, invitePartnerAction } from "./actions";

type Props = {
  partnerId: string;
  status: "PENDING" | "APPROVED" | "SUSPENDED";
  /** null : jamais invité ; sinon état de l'espace partenaire. */
  account: { activatedAt: Date | null } | null;
};

export function PartnerControls({ partnerId, status, account }: Props) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function setStatus(next: "APPROVED" | "SUSPENDED") {
    if (
      next === "SUSPENDED" &&
      !window.confirm("Suspendre cette application ? Ses clés, tickets et sessions seront refusés immédiatement.")
    ) {
      return;
    }
    setError(null);
    setNotice(null);
    start(async () => {
      const r = await setPartnerStatusAction(partnerId, next);
      if (r.error) setError(r.error);
    });
  }

  function invite() {
    if (
      account?.activatedAt &&
      !window.confirm(
        "L'espace partenaire de cette application est déjà activé. Une nouvelle invitation permettra de choisir un nouveau mot de passe et fermera les sessions ouvertes. Continuer ?",
      )
    ) {
      return;
    }
    setError(null);
    setNotice(null);
    start(async () => {
      const r = await invitePartnerAction(partnerId);
      if (r.error) setError(r.error);
      else if (r.message) setNotice(r.message);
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
        <button
          type="button"
          onClick={invite}
          disabled={pending}
          className="inline-flex items-center gap-1.5 bg-brand-soft text-brand-ink border border-brand/25 px-3 py-1.5 rounded-lg text-xs font-medium hover:border-brand/50 disabled:opacity-50 transition-colors"
        >
          <Send className="w-3.5 h-3.5" />
          {account ? "Renvoyer l'invitation" : "Envoyer l'invitation"}
        </button>
      </div>
      <p className="text-xs text-faint">
        Le client_secret se génère dans l&apos;espace partenaire : il n&apos;est jamais affiché dans l&apos;admin.
      </p>
      {error && (
        <p role="alert" className="text-xs text-error bg-error-soft border border-error-line rounded-lg px-3 py-2">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-success bg-success-soft border border-success-line rounded-lg px-3 py-2">
          {notice}
        </p>
      )}
    </div>
  );
}
