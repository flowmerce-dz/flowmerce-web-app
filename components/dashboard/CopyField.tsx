"use client";

// Adresse en lecture seule avec un bouton « Copier ».

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { BTN_GHOST, FIELD } from "@/components/dashboard/ui";

export function CopyField({
  id,
  label,
  value,
  labelHidden = false,
}: {
  id: string;
  label: string;
  value: string;
  /** Libellé réservé aux lecteurs d'écran, si le contexte visuel suffit. */
  labelHidden?: boolean;
}) {
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (copied === "idle") return;
    const t = setTimeout(() => setCopied("idle"), 2500);
    return () => clearTimeout(t);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("done");
    } catch {
      // Presse-papiers refusé (contexte non sécurisé) : le lien est sélectionné
      // pour une copie manuelle.
      inputRef.current?.select();
      setCopied("failed");
    }
  }

  return (
    <div>
      <label htmlFor={id} className={labelHidden ? "sr-only" : "mb-1.5 block text-[12px] text-body"}>
        {label}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          ref={inputRef}
          id={id}
          type="text"
          value={value}
          readOnly
          onFocus={(e) => e.currentTarget.select()}
          className={`${FIELD} font-mono text-[13px]`}
        />
        <button type="button" onClick={copy} className={`${BTN_GHOST} shrink-0`}>
          {copied === "done" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
          {copied === "done" ? "Copié" : "Copier"}
        </button>
      </div>
      <p role="status" aria-live="polite" className="mt-2 min-h-4 text-[12px] text-faint">
        {copied === "done" && "Lien copié dans le presse-papiers."}
        {copied === "failed" && "Copie impossible : le lien est sélectionné, copiez-le manuellement."}
      </p>
    </div>
  );
}
