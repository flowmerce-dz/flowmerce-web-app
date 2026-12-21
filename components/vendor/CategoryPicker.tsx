"use client";

import { SUGGESTED_CATEGORIES } from "@/lib/vendor-categories";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

/**
 * Choix des catégories de produits, partagé entre l'activation du compte
 * (app/invite/[token]) et le profil (/dashboard/profile).
 *
 * De vraies cases à cocher dans un `fieldset` : Tab passe de l'une à l'autre,
 * Espace coche, et le lecteur d'écran annonce le groupe (légende), l'état
 * coché et l'erreur éventuelle. Chaque case porte `name`, si bien que le
 * formulaire envoie les valeurs même sans JavaScript.
 */
export function CategoryPicker({
  id,
  name = "categories",
  legend,
  hint,
  value,
  onChange,
  error,
  disabled,
}: {
  id: string;
  name?: string;
  legend: string;
  hint?: string;
  value: readonly string[];
  onChange: (next: string[]) => void;
  error?: string;
  disabled?: boolean;
}) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint && hintId, error && errorId].filter(Boolean).join(" ") || undefined;

  function toggle(category: string, checked: boolean) {
    // L'ordre d'affichage reste celui de la liste, quel que soit l'ordre des clics.
    const next = new Set(value);
    if (checked) next.add(category);
    else next.delete(category);
    onChange(SUGGESTED_CATEGORIES.map((c) => c.value).filter((v) => next.has(v)));
  }

  return (
    <fieldset
      id={id}
      tabIndex={-1}
      aria-describedby={describedBy}
      aria-invalid={error ? true : undefined}
      disabled={disabled}
      className="m-0 min-w-0 border-0 p-0 outline-none"
    >
      <legend className="mb-2 block text-[13px] font-semibold text-ink">{legend}</legend>
      {hint && (
        <p id={hintId} className="-mt-1 mb-3 text-xs text-body">
          {hint}
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {SUGGESTED_CATEGORIES.map((cat) => {
          const checked = value.includes(cat.value);
          return (
            <label
              key={cat.value}
              className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-control border px-3 py-2 text-[13px] transition-colors active:border-brand has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 ${
                checked
                  ? "border-brand bg-brand-soft font-semibold text-brand-ink"
                  : error
                    ? "border-error-line bg-surface text-ink hover:border-brand/40"
                    : "border-line bg-surface text-ink hover:border-brand/40"
              }`}
            >
              <input
                type="checkbox"
                name={name}
                value={cat.value}
                checked={checked}
                onChange={(e) => toggle(cat.value, e.target.checked)}
                className={`size-4 shrink-0 cursor-pointer rounded accent-brand disabled:cursor-not-allowed ${FOCUS}`}
              />
              <span className="min-w-0">{cat.label}</span>
            </label>
          );
        })}
      </div>

      {error && (
        <p id={errorId} className="mt-2 text-xs font-medium text-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
