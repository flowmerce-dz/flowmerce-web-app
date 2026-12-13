"use client";

// Erreur inattendue d'une page (dont la vérification impossible d'une session
// partenaire : l'accès est refusé tant que la base ne répond pas). Aucun
// détail technique affiché ; `digest` seul, pour retrouver l'erreur dans les
// journaux du serveur.

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Côté navigateur, seulement l'identifiant : le message peut être technique.
    if (error.digest) console.error("page_error", error.digest);
  }, [error]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-page px-4 font-sans text-ink">
      <div className="w-full max-w-md rounded-card border border-line bg-surface p-8 text-center shadow-sm shadow-ink/5">
        <span
          aria-hidden
          className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-warning-soft text-warning"
        >
          <AlertTriangle size={22} />
        </span>
        <h1 className="text-lg font-bold text-ink">Service momentanément indisponible</h1>
        <p className="mt-1.5 text-[14px] leading-relaxed text-body">
          Cette page n’a pas pu être affichée. Réessayez dans un instant ; si le problème persiste, contactez-nous.
        </p>
        <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
          <button
            type="button"
            onClick={reset}
            className={`inline-flex items-center justify-center gap-2 rounded-control bg-brand px-5 py-2.5 text-sm font-semibold text-on-brand transition-colors hover:bg-brand-dark ${FOCUS}`}
          >
            <RotateCcw size={15} aria-hidden />
            Réessayer
          </button>
          <Link
            href="/"
            className={`inline-flex items-center justify-center rounded-control border border-line bg-surface px-5 py-2.5 text-sm font-semibold text-ink transition-colors hover:border-brand/40 ${FOCUS}`}
          >
            Retour à l’accueil
          </Link>
        </div>
        {error.digest && (
          <p className="mt-5 text-[11px] text-faint">
            Référence : <span className="font-mono">{error.digest}</span>
          </p>
        )}
      </div>
    </main>
  );
}
