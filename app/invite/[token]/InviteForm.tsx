"use client";

import { useActionState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { AUTH_BTN_PRIMARY, AUTH_INPUT, AUTH_LABEL, AUTH_NOTICE_ERROR } from "@/components/auth/AuthShell";
import { acceptInvitationAction, type InviteFormState } from "./actions";

export function InviteForm({ token, email }: { token: string; email: string }) {
  const [state, formAction, pending] = useActionState<InviteFormState, FormData>(
    acceptInvitationAction.bind(null, token),
    {},
  );

  return (
    <form action={formAction} className="flex flex-col gap-5">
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
          aria-describedby="password-hint"
          className={AUTH_INPUT}
        />
        <p id="password-hint" className="mt-1.5 text-xs text-faint">
          8 caractères minimum.
        </p>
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
          className={AUTH_INPUT}
        />
      </div>

      <div className="mt-3 border-t border-line pt-5">
        <button type="submit" disabled={pending} className={`${AUTH_BTN_PRIMARY} w-full sm:w-auto`}>
          {pending && <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden />}
          {pending ? "Enregistrement" : "Définir mon mot de passe"}
        </button>
      </div>
    </form>
  );
}
