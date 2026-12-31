"use client";

import { startTransition, useActionState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { AUTH_BTN_PRIMARY, AUTH_INPUT, AUTH_LABEL, AUTH_NOTICE_OK } from "@/components/auth/AuthShell";
import { forgotPasswordAction, type ForgotPasswordState } from "./actions";

export function ForgotPasswordForm() {
  const [state, formAction, pending] = useActionState<ForgotPasswordState, FormData>(forgotPasswordAction, {});

  // Soumission manuelle : avec `action` seul, React viderait le champ après
  // l'envoi. `action` reste posé pour un envoi sans JavaScript.
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <>
      {state.sent && !pending && (
        <div role="status" className={`mb-6 ${AUTH_NOTICE_OK}`}>
          <CheckCircle2 size={16} className="mt-px shrink-0" aria-hidden />
          <div>
            <p className="font-semibold">Si un compte existe avec cette adresse, vous recevrez un lien.</p>
            <p className="mt-1">
              Il est valable 1 heure. Rien reçu ? Regardez dans vos courriers indésirables. Vous pouvez
              faire 3 demandes par heure.
            </p>
          </div>
        </div>
      )}

      <form action={formAction} onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
        <div>
          <label htmlFor="email" className={AUTH_LABEL}>
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? "email-error" : undefined}
            className={AUTH_INPUT}
          />
          {state.error && (
            <p id="email-error" role="alert" className="mt-1.5 text-xs font-medium text-error">
              {state.error}
            </p>
          )}
        </div>

        <button type="submit" disabled={pending} className={`${AUTH_BTN_PRIMARY} mt-1 w-full`}>
          {pending && <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />}
          {pending ? "Envoi en cours" : "Recevoir un lien"}
        </button>
      </form>
    </>
  );
}
