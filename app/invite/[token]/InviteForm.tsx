"use client";

import { startTransition, useActionState, useState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { AUTH_BTN_PRIMARY, AUTH_INPUT, AUTH_LABEL, AUTH_NOTICE_ERROR } from "@/components/auth/AuthShell";
import { CategoryPicker } from "@/components/vendor/CategoryPicker";
import { CATEGORIES_REQUIRED_MESSAGE } from "@/lib/vendor-categories";
import { acceptInvitationAction, type InviteFormState } from "./actions";

const FIELD_ERROR = "mt-1.5 text-xs font-medium text-error";

export function InviteForm({
  token,
  email,
  initialCategories,
}: {
  token: string;
  email: string;
  /** Catégories déjà enregistrées sur le compte (invitation antérieure), précochées. */
  initialCategories: string[];
}) {
  const [state, formAction, pending] = useActionState<InviteFormState, FormData>(
    acceptInvitationAction.bind(null, token),
    {},
  );
  const [categories, setCategories] = useState<string[]>(initialCategories);
  const [localError, setLocalError] = useState<string>();

  const errors = state.fieldErrors ?? {};
  const categoriesError = localError ?? errors.categories;

  // Soumission manuelle : avec `action` seul, React réinitialise le formulaire
  // après chaque envoi, y compris en cas d'erreur, et les cases cochées
  // seraient perdues. `action` reste posé pour un envoi sans JavaScript.
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (categories.length === 0) {
      setLocalError(CATEGORIES_REQUIRED_MESSAGE);
      document.getElementById("categories")?.focus();
      return;
    }
    setLocalError(undefined);
    const data = new FormData(e.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} className="flex flex-col gap-6">
      {state.error && (
        <p role="alert" className={AUTH_NOTICE_ERROR}>
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          <span>
            {state.error}
            {state.expired && " Contactez-nous pour recevoir une nouvelle invitation."}
          </span>
        </p>
      )}

      {/* Aide les gestionnaires de mots de passe à associer le compte. */}
      <input type="email" name="username" value={email} autoComplete="username" readOnly hidden />

      <CategoryPicker
        id="categories"
        legend="Ce que vous vendez"
        hint="Cochez au moins une catégorie. Vous pourrez les modifier plus tard dans votre profil."
        value={categories}
        onChange={(next) => {
          setCategories(next);
          if (next.length > 0) setLocalError(undefined);
        }}
        error={categoriesError}
      />

      <div className="grid gap-5 border-t border-line pt-6 sm:grid-cols-2">
        <div>
          <label htmlFor="password" className={AUTH_LABEL}>
            Mot de passe
          </label>
          <input
            id="password"
            name="password"
            type="password"
            required
            minLength={8}
            maxLength={72}
            autoComplete="new-password"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? "password-error" : "password-hint"}
            className={AUTH_INPUT}
          />
          {errors.password ? (
            <p id="password-error" className={FIELD_ERROR}>{errors.password}</p>
          ) : (
            <p id="password-hint" className="mt-1.5 text-xs text-faint">8 caractères minimum.</p>
          )}
        </div>
        <div>
          <label htmlFor="confirm" className={AUTH_LABEL}>
            Confirmer le mot de passe
          </label>
          <input
            id="confirm"
            name="confirm"
            type="password"
            required
            minLength={8}
            maxLength={72}
            autoComplete="new-password"
            aria-invalid={errors.confirm ? true : undefined}
            aria-describedby={errors.confirm ? "confirm-error" : undefined}
            className={AUTH_INPUT}
          />
          {errors.confirm && (
            <p id="confirm-error" className={FIELD_ERROR}>{errors.confirm}</p>
          )}
        </div>
      </div>

      <div className="border-t border-line pt-5">
        <button type="submit" disabled={pending} className={`${AUTH_BTN_PRIMARY} w-full sm:w-auto`}>
          {pending && <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden />}
          {pending ? "Activation" : "Activer mon compte"}
        </button>
      </div>
    </form>
  );
}
