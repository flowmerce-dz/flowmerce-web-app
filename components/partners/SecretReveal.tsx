"use client";

import { useState } from "react";
import { Copy, Check, AlertTriangle } from "lucide-react";

type Props = { clientId?: string; clientSecret: string };

// Affichage unique : le secret ne vient que de la valeur de retour de l'action
// (état client), jamais d'une URL ni d'une relecture serveur.
// Le conteneur n'est pas une région live (le secret serait lu à voix haute) :
// seul le résultat de la copie est annoncé.
export function SecretReveal({ clientId, clientSecret }: Props) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied(null);
    }
  }

  const rows = [
    ...(clientId ? [{ label: "client_id", value: clientId }] : []),
    { label: "client_secret", value: clientSecret },
  ];

  return (
    <div className="bg-warning-soft border border-warning-line rounded-lg px-4 py-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <AlertTriangle size={14} className="text-warning shrink-0 mt-0.5" aria-hidden />
        <p className="text-xs font-medium text-warning">
          Ce secret ne sera plus jamais affiché. Enregistrez-le maintenant dans un gestionnaire de secrets.
        </p>
      </div>
      {rows.map(({ label, value }) => (
        <div key={label}>
          <p className="text-[11px] leading-none text-warning mb-1">{label}</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 min-w-0 break-all bg-surface border border-warning-line rounded px-2 py-1.5 text-xs text-ink">
              {value}
            </code>
            <button
              type="button"
              onClick={() => copy(label, value)}
              className="inline-flex items-center gap-1.5 bg-surface text-ink-2 border border-line px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-paper transition-colors shrink-0"
            >
              {copied === label ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied === label ? "Copié" : "Copier"}
            </button>
          </div>
        </div>
      ))}
      <span aria-live="polite" className="sr-only">
        {copied ? "Copié" : ""}
      </span>
    </div>
  );
}
