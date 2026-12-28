"use client";

// Génération du client_secret : code e-mail, puis affichage unique. Le secret
// ne vit que dans l'état de ce composant ; il n'est jamais relu du serveur.

import { useState, useTransition } from "react";
import Link from "next/link";
import { KeyRound, Loader2, TriangleAlert } from "lucide-react";
import { generateSecretAction, requestSecretCodeAction, type SecretStepResult } from "@/app/espace-partenaire/actions";
import { SecretReveal } from "@/components/partners/SecretReveal";
import { ALERT, BTN_PRIMARY, BTN_SECONDARY, FIELD, LABEL } from "./ui";

type Step = "idle" | "code" | "done";

export function SecretPanel({ hasSecret, suspended, email }: { hasSecret: boolean; suspended: boolean; email: string }) {
  const [step, setStep] = useState<Step>("idle");
  const [error, setError] = useState<{ text: string; expired?: boolean } | null>(null);
  const [revealed, setRevealed] = useState<{ clientId: string; clientSecret: string } | null>(null);
  const [code, setCode] = useState("");
  const [pending, start] = useTransition();

  const handle = (r: SecretStepResult) => {
    if ("error" in r) return setError({ text: r.error, expired: r.expired });
    setError(null);
    if (r.step === "code_sent") setStep("code");
    if (r.step === "done") {
      setRevealed({ clientId: r.clientId, clientSecret: r.clientSecret });
      setStep("done");
      setCode("");
    }
  };

  const requestCode = () => {
    if (hasSecret && !window.confirm("Générer un nouveau secret ? L’ancien cessera de fonctionner dès la confirmation.")) return;
    start(async () => handle(await requestSecretCodeAction()));
  };
  const confirm = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => handle(await generateSecretAction(code)));
  };

  if (suspended) {
    return (
      <p className={ALERT}>
        <TriangleAlert size={16} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
        Votre plateforme est suspendue : la génération du secret est désactivée. Contactez Flowmerce.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {step === "done" && revealed && <SecretReveal clientId={revealed.clientId} clientSecret={revealed.clientSecret} />}

      {step !== "code" && (
        <button type="button" onClick={requestCode} disabled={pending} className={step === "done" ? BTN_SECONDARY : BTN_PRIMARY}>
          {pending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <KeyRound size={16} aria-hidden />}
          {hasSecret || step === "done" ? "Générer un nouveau secret" : "Générer mon secret"}
        </button>
      )}

      {step === "code" && (
        <form onSubmit={confirm} className="space-y-3">
          <p className="text-[13px] text-body">
            Un code à 6 chiffres vient d’être envoyé à <bdi dir="ltr" className="font-semibold text-ink">{email}</bdi>. Il est
            valable 10 minutes.
          </p>
          <div className="max-w-48">
            <label htmlFor="secret-code" className={LABEL}>Code de confirmation</label>
            <input id="secret-code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric"
              autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} required disabled={pending} dir="ltr"
              className={`${FIELD} tracking-[0.3em]`} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending || code.replace(/\s/g, "").length !== 6} className={BTN_PRIMARY}>
              {pending && <Loader2 size={16} className="animate-spin" aria-hidden />}
              Confirmer et générer
            </button>
            <button type="button" onClick={() => start(async () => handle(await requestSecretCodeAction()))}
              disabled={pending} className={BTN_SECONDARY}>
              Renvoyer un code
            </button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className={ALERT}>
          <TriangleAlert size={16} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
          <span>
            {error.text}{" "}
            {error.expired && <Link href="/espace-partenaire/connexion" className="font-semibold underline">Se reconnecter</Link>}
          </span>
        </p>
      )}
    </div>
  );
}
