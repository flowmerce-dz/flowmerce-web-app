"use client";

import { useActionState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { loginAction, type FormResult } from "@/app/espace-partenaire/actions";
import { ALERT, BTN_PRIMARY, CARD, FIELD, LABEL } from "./ui";

export function LoginForm() {
  const [state, action, pending] = useActionState<FormResult, FormData>(loginAction, null);
  return (
    <form action={action} className={CARD}>
      <div>
        <label htmlFor="email" className={LABEL}>E-mail</label>
        <input id="email" name="email" type="email" required autoComplete="username" dir="ltr"
          maxLength={200} disabled={pending} className={FIELD} />
      </div>
      <div className="mt-5">
        <label htmlFor="password" className={LABEL}>Mot de passe</label>
        <input id="password" name="password" type="password" required autoComplete="current-password"
          maxLength={200} disabled={pending} className={FIELD} />
      </div>
      {state?.error && (
        <p role="alert" className={`mt-5 ${ALERT}`}>
          <TriangleAlert size={16} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
          {state.error}
        </p>
      )}
      <button type="submit" disabled={pending} className={`mt-6 w-full ${BTN_PRIMARY}`}>
        {pending && <Loader2 size={16} className="animate-spin" aria-hidden />}
        Se connecter
      </button>
    </form>
  );
}
