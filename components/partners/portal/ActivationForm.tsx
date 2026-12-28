"use client";

// Le jeton d'invitation est lu dans le fragment (#…) de l'adresse : il n'a
// jamais été envoyé au serveur ni inscrit dans un journal. Il est retiré de
// la barre d'adresse dès la lecture, puis transmis avec le mot de passe.

import { useActionState, useEffect, useState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { activateAction, type FormResult } from "@/app/espace-partenaire/actions";
import { ALERT, BTN_PRIMARY, CARD, FIELD, LABEL } from "./ui";

const TOKEN_RE = /^fpi_[A-Za-z0-9_-]{43}$/;

export function ActivationForm() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [state, action, pending] = useActionState<FormResult, FormData>(activateAction, null);

  useEffect(() => {
    const raw = window.location.hash.slice(1);
    // Lecture unique du fragment au chargement : un effet est le bon endroit.
    setToken(TOKEN_RE.test(raw) ? raw : null);
    if (raw) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  if (token === undefined) return <div className={CARD} aria-busy="true" />;

  if (token === null) {
    return (
      <div className={CARD}>
        <p role="alert" className={ALERT}>
          <TriangleAlert size={16} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
          Lien d’activation incomplet ou invalide. Ouvrez le lien reçu par e-mail tel quel, ou demandez une nouvelle
          invitation à Flowmerce.
        </p>
      </div>
    );
  }

  return (
    <form action={action} className={CARD}>
      <input type="hidden" name="token" value={token} />
      <div>
        <label htmlFor="password" className={LABEL}>Nouveau mot de passe</label>
        <input id="password" name="password" type="password" required minLength={12} maxLength={200}
          autoComplete="new-password" disabled={pending} aria-describedby="password-hint" className={FIELD} />
        <p id="password-hint" className="mt-1.5 text-xs text-faint">
          12 caractères minimum. Une phrase de passe est plus sûre qu’un mot compliqué.
        </p>
      </div>
      <div className="mt-5">
        <label htmlFor="confirm" className={LABEL}>Confirmer le mot de passe</label>
        <input id="confirm" name="confirm" type="password" required minLength={12} maxLength={200}
          autoComplete="new-password" disabled={pending} className={FIELD} />
      </div>
      {state?.error && (
        <p role="alert" className={`mt-5 ${ALERT}`}>
          <TriangleAlert size={16} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
          {state.error}
        </p>
      )}
      <button type="submit" disabled={pending} className={`mt-6 w-full ${BTN_PRIMARY}`}>
        {pending && <Loader2 size={16} className="animate-spin" aria-hidden />}
        Activer mon espace
      </button>
    </form>
  );
}
