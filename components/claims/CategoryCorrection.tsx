"use client";

// components/claims/CategoryCorrection.tsx — Flowmerce
//
// Ligne « Catégorie » de la fiche Commande d'une réclamation. Affiche la
// catégorie en vigueur — « déclarée : X, corrigée : Y » après une correction —
// et, tant que la réclamation est en attente, permet au marchand de la
// corriger parmi ses catégories. Les règles par catégorie s'appliquent ensuite
// à la catégorie corrigée (PATCH /api/claims/[claimId]/category).

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { BTN_GHOST, BTN_PRIMARY, FIELD, FOCUS } from "@/components/dashboard/ui";
import { categoryCorrectionText, type CategoryCorrection as Correction } from "@/lib/claim-category";
import { categoryLabel } from "@/lib/vendor-categories";

type Props = {
  claimId:    string;
  category:   string;
  correction: Correction | null;
  /** Catégories du marchand ; vide : pas de correction possible. */
  options:    readonly string[];
  /** Effet de la règle de la catégorie en vigueur, quand elle restreint. */
  ruleNote?:  string | null;
};

export function CategoryCorrection({ claimId, category, correction, options, ruleNote }: Props) {
  const router  = useRouter();
  const selectId = useId();
  const [editing, setEditing] = useState(false);
  const [value,   setValue]   = useState(category);
  const [saving,  setSaving]  = useState(false);
  const [error,   setError]   = useState<string | null>(null);

  const editable = options.length >= 2;

  const save = async () => {
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/claims/${claimId}/category`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ category: value }),
    }).catch(() => null);
    setSaving(false);

    if (!res?.ok) {
      const detail = await res?.json().catch(() => null);
      setError(detail?.error ?? "La correction a échoué. Réessayez.");
      return;
    }
    setEditing(false);
    router.refresh();
  };

  if (editing) {
    return (
      <div className="flex flex-col items-stretch gap-2 text-left">
        <label htmlFor={selectId} className="text-[12px] font-normal text-body">
          Catégorie corrigée
        </label>
        <select
          id={selectId}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={saving}
          className={FIELD}
        >
          {options.map((c) => (
            <option key={c} value={c}>{categoryLabel(c)}</option>
          ))}
        </select>
        <p className="text-[12px] font-normal text-body">
          Les règles de cette catégorie s’appliqueront à votre décision.
        </p>
        {error && (
          <p role="alert" className="rounded-control border border-error-line bg-error-soft px-3 py-2 text-[12px] font-normal text-error">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => { setEditing(false); setValue(category); setError(null); }}
            disabled={saving}
            className={BTN_GHOST}
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || value === category}
            className={BTN_PRIMARY}
          >
            {saving ? "Enregistrement…" : "Enregistrer"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <span>{correction ? categoryCorrectionText(correction) : categoryLabel(category)}</span>
      {ruleNote && <span className="text-[12px] font-normal text-body">{ruleNote}</span>}
      {editable && (
        <button
          type="button"
          onClick={() => { setValue(category); setEditing(true); }}
          className={`rounded-control px-1.5 py-1 text-[12px] font-semibold text-brand-ink hover:underline ${FOCUS}`}
        >
          Corriger la catégorie
        </button>
      )}
    </div>
  );
}
