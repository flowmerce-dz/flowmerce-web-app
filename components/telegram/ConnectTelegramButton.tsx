"use client";

// Bouton « Connecter Telegram » (dashboard vendeur) : ouvre le
// lien t.me à usage unique dans un nouvel onglet ; la page d'origine reste
// ouverte et se met à jour au retour.
//
// Textes et style reçus de la page qui l'affiche.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";

export type ConnectTelegramResult = { url: string } | { error: true };

export function ConnectTelegramButton({
  action,
  label,
  errorText,
  className,
}: {
  /** Action serveur qui crée le lien t.me de la session en cours. */
  action: () => Promise<ConnectTelegramResult>;
  label: string;
  errorText: string;
  className: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState(false);

  const onClick = () => {
    setError(false);
    // L'onglet est ouvert pendant le clic : ouvert après la réponse du
    // serveur, le navigateur le bloquerait comme une fenêtre surgissante.
    const tab = window.open("", "_blank");
    // Même protection que rel="noopener" : la page ouverte ne peut pas agir
    // sur celle-ci.
    if (tab) tab.opener = null;

    startTransition(async () => {
      const res = await action().catch(() => null);
      const url = res && "url" in res ? res.url : null;
      if (!url) {
        tab?.close();
        setError(true);
        return;
      }
      if (tab) {
        tab.location.href = url;
        // Au retour sur cet onglet, la liaison apparaît sur la page.
        window.addEventListener("focus", () => router.refresh(), { once: true });
      } else {
        // Nouvel onglet refusé par le navigateur : même onglet.
        window.location.href = url;
      }
    });
  };

  return (
    <div>
      <button type="button" onClick={onClick} disabled={pending} className={className}>
        {pending ? (
          <Loader2 size={14} className="animate-spin" aria-hidden />
        ) : (
          <Send size={14} aria-hidden className="rtl:-scale-x-100" />
        )}
        {label}
      </button>
      {error && (
        <p role="alert" className="mt-1 text-[12px] font-medium text-red-700">
          {errorText}
        </p>
      )}
    </div>
  );
}
