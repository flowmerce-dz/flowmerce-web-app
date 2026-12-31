"use client";

import { startTransition, useActionState, useState } from "react";
import Link from "next/link";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import {
  AUTH_BTN_PRIMARY,
  AUTH_INPUT,
  AUTH_LABEL,
  AUTH_LINK,
  AUTH_NOTICE_ERROR,
} from "@/components/auth/AuthShell";
import { newPasswordAction, type NewPasswordState } from "./actions";

const FIELD_ERROR = "mt-1.5 text-xs font-medium text-error";

export function NewPasswordForm({ token, email }: { token: string; email: string }) {
  const [state, formAction, pending] = useActionState<NewPasswordState, FormData>(
    newPasswordAction.bind(null, token),
    {},
  );
  const [visible, setVisible] = useState(false);
  const errors = state.fieldErrors ?? {};
  const type = visible ? "text" : "password";

  // Soumission manuelle : avec `action` seul, React viderait les champs après
  // une erreur. `action` reste posé pour un envoi sans JavaScript.
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
      {state.error && (
        <p role="alert" className={AUTH_NOTICE_ERROR}>
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          <span>
            {state.error}{" "}
            {state.linkDead && (
              <Link href="/auth/mot-de-passe-oublie" className={AUTH_LINK}>
                Demander un nouveau lien
              </Link>
            )}
          </span>
        </p>
      )}

      {/* Aide les gestionnaires de mots de passe à associer le compte. */}
      <input type="email" name="username" value={email} autoComplete="username" readOnly hidden />

      <div>
        <label htmlFor="password" className={AUTH_LABEL}>
          Nouveau mot de passe
        </label>
        <div className="relative">
          <input
            id="password"
            name="password"
            type={type}
            required
            minLength={8}
            maxLength={72}
            autoComplete="new-password"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? "password-error" : "password-hint"}
            className={`${AUTH_INPUT} pr-11`}
          />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? "Masquer les mots de passe" : "Afficher les mots de passe"}
            aria-pressed={visible}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-control p-1 text-faint transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            {visible ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
          </button>
        </div>
        {errors.password ? (
          <p id="password-error" role="alert" className={FIELD_ERROR}>{errors.password}</p>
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
          type={type}
          required
          minLength={8}
          maxLength={72}
          autoComplete="new-password"
          aria-invalid={errors.confirm ? true : undefined}
          aria-describedby={errors.confirm ? "confirm-error" : undefined}
          className={AUTH_INPUT}
        />
        {errors.confirm && (
          <p id="confirm-error" role="alert" className={FIELD_ERROR}>{errors.confirm}</p>
        )}
      </div>

      <button type="submit" disabled={pending} className={`${AUTH_BTN_PRIMARY} mt-1 w-full`}>
        {pending && <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />}
        {pending ? "Enregistrement" : "Changer mon mot de passe"}
      </button>
    </form>
  );
}
