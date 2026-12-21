"use client";

// Lien public du portail de retour sans compte (`/r/<slug>`), affiché dans le
// profil du marchand pour qu'il le diffuse à ses clients. Lecture seule : le
// slug est attribué à la création du compte et n'est jamais modifiable.

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { BTN_GHOST, Card, CardTitle, FIELD } from "@/components/dashboard/ui";

export function PublicReturnLink({ url }: { url: string | null }) {
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (copied === "idle") return;
    const t = setTimeout(() => setCopied("idle"), 2500);
    return () => clearTimeout(t);
  }, [copied]);

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied("done");
    } catch {
      // Presse-papiers refusé (contexte non sécurisé) : le lien est sélectionné
      // pour une copie manuelle.
      inputRef.current?.select();
      setCopied("failed");
    }
  }

  return (
    <Card className="mb-6">
      <CardTitle>Lien de retour pour vos clients</CardTitle>
      <p className="mb-3 text-[13px] text-body">
        Vos clients sans compte y retrouvent leur colis livré avec leur numéro de suivi et leur
        téléphone, puis déposent leur demande de retour.
      </p>
      {url ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="public-return-link" className="sr-only">
            Lien de retour
          </label>
          <input
            ref={inputRef}
            id="public-return-link"
            type="text"
            value={url}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
            className={`${FIELD} font-mono text-[13px]`}
          />
          <button type="button" onClick={copy} className={`${BTN_GHOST} shrink-0`}>
            {copied === "done" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            {copied === "done" ? "Copié" : "Copier"}
          </button>
        </div>
      ) : (
        <p className="text-[13px] text-faint">Lien en cours de préparation. Rechargez la page.</p>
      )}
      <p role="status" aria-live="polite" className="mt-2 min-h-4 text-[12px] text-faint">
        {copied === "done" && "Lien copié dans le presse-papiers."}
        {copied === "failed" && "Copie impossible : le lien est sélectionné, copiez-le manuellement."}
      </p>
    </Card>
  );
}
