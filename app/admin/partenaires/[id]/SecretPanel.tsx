"use client";

import { useRef, useState, useTransition } from "react";
import { KeyRound, RefreshCw } from "lucide-react";
import { SecretReveal } from "@/components/partners/SecretReveal";
import { rotateSecretAction } from "../actions";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

/**
 * Génération ou remplacement du client_secret, après confirmation. Le secret ne
 * vit que dans l'état de ce composant : affiché une fois, jamais relu.
 * Rendu seulement pour une connexion ni suspendue ni publique (la page décide,
 * le serveur refuse de nouveau).
 */
export function SecretPanel({ partnerId, hasSecret }: { partnerId: string; hasSecret: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ clientId?: string; clientSecret: string } | null>(null);

  const replace = hasSecret;
  const label = replace ? "Remplacer le secret" : "Générer le secret";

  function confirm() {
    dialogRef.current?.close();
    setError(null);
    setRevealed(null);
    start(async () => {
      const r = await rotateSecretAction(partnerId);
      if (r.clientSecret) setRevealed({ clientId: r.clientId, clientSecret: r.clientSecret });
      else setError(r.error ?? "L'opération a échoué. Réessayez.");
    });
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => dialogRef.current?.showModal()}
        disabled={pending}
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50 transition-colors ${FOCUS} ${
          replace
            ? "bg-surface text-ink-2 border border-line hover:bg-paper"
            : "bg-brand text-on-brand hover:bg-brand-dark"
        }`}
      >
        {replace ? <RefreshCw className="w-3.5 h-3.5" aria-hidden /> : <KeyRound className="w-3.5 h-3.5" aria-hidden />}
        {pending ? "Génération…" : label}
      </button>

      {error && (
        <p role="alert" className="text-xs text-error bg-error-soft border border-error-line rounded-lg px-3 py-2">
          {error}
        </p>
      )}
      {revealed && (
        <div className="space-y-2">
          <SecretReveal clientId={revealed.clientId} clientSecret={revealed.clientSecret} />
          <p className="text-xs text-muted">
            Mettez à jour ce secret dans les variables d&apos;environnement Vercel de l&apos;app concernée.
          </p>
        </div>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby="secret-dialog-title"
        aria-describedby="secret-dialog-body"
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-line bg-surface p-0 text-ink shadow-lg backdrop:bg-ink/40"
      >
        <div className="px-5 py-4 border-b border-line">
          <h3 id="secret-dialog-title" className="text-sm font-semibold text-ink">
            {replace ? "Remplacer le secret ?" : "Générer le secret ?"}
          </h3>
        </div>
        <div id="secret-dialog-body" className="px-5 py-4 text-xs text-ink-2 leading-relaxed">
          {replace ? (
            <ul className="list-disc pl-4 space-y-1.5">
              <li>L&apos;ancien secret cesse de marcher tout de suite.</li>
              <li>Les boutiques déjà connectées continuent de fonctionner.</li>
              <li>
                Aucune nouvelle boutique ne peut se connecter tant que le nouveau secret n&apos;est pas mis à
                jour dans Vercel.
              </li>
            </ul>
          ) : (
            <p>Le secret ne sera affiché qu&apos;une seule fois. Enregistrez-le ensuite dans Vercel.</p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 px-5 py-3 border-t border-line bg-paper rounded-b-xl">
          {/* Focus initial sur « Annuler » : l'action ne se lance pas d'un appui sur Entrée. */}
          <button
            type="button"
            autoFocus
            onClick={() => dialogRef.current?.close()}
            className={`inline-flex items-center px-3 py-1.5 rounded-lg text-xs font-medium bg-surface text-ink-2 border border-line hover:bg-paper transition-colors ${FOCUS}`}
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={confirm}
            className={`inline-flex items-center px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${FOCUS} ${
              replace ? "bg-error text-on-brand hover:bg-error-hover" : "bg-brand text-on-brand hover:bg-brand-dark"
            }`}
          >
            {label}
          </button>
        </div>
      </dialog>
    </div>
  );
}
