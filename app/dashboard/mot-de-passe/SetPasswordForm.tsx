"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2 } from "lucide-react";
import { BTN_GHOST, BTN_PRIMARY, Card, FIELD, Notice } from "@/components/dashboard/ui";
import { sendPasswordCodeAction, setPasswordAction } from "./actions";

/**
 * `requireCode` : session ouverte par une plateforme partenaire — un code
 * envoyé à l'adresse du compte est exigé pour définir le mot de passe.
 */
export function SetPasswordForm({ requireCode = false }: { requireCode?: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [sending, startSending] = useTransition();
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");

  if (done) {
    return (
      <Notice
        tone="info"
        icon={CheckCircle2}
        title="Mot de passe défini"
        action={
          <Link href="/dashboard" className={BTN_PRIMARY}>
            Retour au tableau de bord
          </Link>
        }
      >
        Mot de passe défini. Vous pouvez désormais vous connecter directement à Flowmerce et
        créer des clés API.
      </Notice>
    );
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    setError("");
    startTransition(async () => {
      try {
        const result = await setPasswordAction(formData);
        if ("error" in result) {
          setError(result.error);
          return;
        }
        setDone(true);
        router.refresh();
      } catch {
        setError("Service temporairement indisponible. Réessayez.");
      }
    });
  }

  function sendCode() {
    setError("");
    startSending(async () => {
      try {
        const result = await sendPasswordCodeAction();
        if ("error" in result) {
          setError(result.error);
          return;
        }
        setCodeSent(true);
        setCode("");
      } catch {
        setError("Service temporairement indisponible. Réessayez.");
      }
    });
  }

  const busy = pending || sending;

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label htmlFor="password" className="mb-2 block text-[13px] font-semibold text-ink">
            Nouveau mot de passe
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={72}
            aria-describedby="password-hint"
            className={FIELD}
          />
          <p id="password-hint" className="mt-1.5 text-[12px] text-faint">
            Entre 8 et 72 caractères.
          </p>
        </div>

        <div>
          <label htmlFor="confirmPassword" className="mb-2 block text-[13px] font-semibold text-ink">
            Confirmer le mot de passe
          </label>
          <input
            id="confirmPassword"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            required
            className={FIELD}
          />
        </div>

        {requireCode && (
          <div>
            <p className="mb-3 text-[13px] text-body">
              Vous êtes connecté via une plateforme partenaire : confirmez que vous êtes bien le
              titulaire du compte avec un code envoyé à votre adresse e-mail.
            </p>
            <button type="button" onClick={sendCode} disabled={busy} className={BTN_GHOST}>
              {sending && <Loader2 size={15} className="animate-spin" aria-hidden />}
              {codeSent ? "Renvoyer un code" : "Recevoir un code par e-mail"}
            </button>
            {codeSent && (
              <p role="status" className="mt-2 text-[12px] text-body">
                Code envoyé. Il est valable 10 minutes.
              </p>
            )}
            <label htmlFor="password-code" className="mb-2 mt-4 block text-[13px] font-semibold text-ink">
              Code à 6 chiffres
            </label>
            <input
              id="password-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              disabled={busy}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className={FIELD}
            />
          </div>
        )}

        {error && (
          <p role="alert" className="text-[13px] font-medium text-error">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || (requireCode && code.length !== 6)}
          className={BTN_PRIMARY}
        >
          {pending && <Loader2 size={15} className="animate-spin" aria-hidden />}
          {pending ? "Enregistrement" : "Définir le mot de passe"}
        </button>
      </form>
    </Card>
  );
}
