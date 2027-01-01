"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { AUTH_BTN_PRIMARY, AUTH_INPUT, AUTH_LABEL, AUTH_LINK } from "@/components/auth/AuthShell";
import { PrivacyLink } from "@/components/layout/PrivacyLink";

type Status = "idle" | "sending" | "sent";

export function WaitlistForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("sending");
    setError("");

    const data = Object.fromEntries(new FormData(e.currentTarget));

    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Inscription impossible. Réessayez dans quelques minutes.");
        setStatus("idle");
        return;
      }
      setStatus("sent");
    } catch {
      setError("Erreur de connexion au serveur.");
      setStatus("idle");
    }
  }

  if (status === "sent") {
    return (
      <div role="status" className="flex flex-col items-start gap-4">
        <span className="flex size-10 items-center justify-center rounded-full bg-paper-2 text-success">
          <CheckCircle2 size={20} aria-hidden />
        </span>
        <div>
          <p className="text-[15px] font-semibold text-ink">Merci, votre demande est enregistrée.</p>
          <p className="mt-1 text-[14px] leading-relaxed text-body">
            Nous vous contacterons dès que votre compte sera prêt. Vous recevrez alors un email
            pour définir votre mot de passe.
          </p>
        </div>
        <Link href="/" className={AUTH_LINK}>
          Retour au site
        </Link>
      </div>
    );
  }

  const sending = status === "sending";

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      {error && (
        <p
          role="alert"
          className="flex items-start gap-2.5 rounded-control border border-error px-3.5 py-3 text-[13px] text-error"
        >
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          {error}
        </p>
      )}

      {/* Champ piège : hors écran, ignoré par les humains et les lecteurs d'écran.
          Son nom ne doit correspondre à aucun type connu de l'autofill : nommé
          « website », il était rempli par le navigateur et les vraies
          inscriptions étaient écartées comme des robots. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="fm_hp">Ne pas remplir</label>
        <input
          id="fm_hp"
          name="fm_hp"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          data-form-type="other"
        />
      </div>

      <div>
        <label htmlFor="name" className={AUTH_LABEL}>
          Nom complet
        </label>
        <input
          id="name"
          name="name"
          type="text"
          required
          minLength={2}
          maxLength={120}
          autoComplete="name"
          className={AUTH_INPUT}
        />
      </div>
      <div>
        <label htmlFor="shopName" className={AUTH_LABEL}>
          Nom de la boutique
        </label>
        <input
          id="shopName"
          name="shopName"
          type="text"
          required
          minLength={2}
          maxLength={200}
          autoComplete="organization"
          className={AUTH_INPUT}
        />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="phone" className={AUTH_LABEL}>
            Téléphone
          </label>
          <input
            id="phone"
            name="phone"
            type="tel"
            required
            autoComplete="tel"
            placeholder="05 55 12 34 56"
            className={AUTH_INPUT}
          />
        </div>
        <div>
          <label htmlFor="email" className={AUTH_LABEL}>
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            maxLength={200}
            autoComplete="email"
            className={AUTH_INPUT}
          />
        </div>
      </div>

      <div className="mt-3 border-t border-line pt-5">
        <p className="mb-4 text-[13px] leading-relaxed text-body">
          Ces informations servent à créer votre compte et à vous contacter.{" "}
          <PrivacyLink className={`${AUTH_LINK} underline decoration-1 underline-offset-4`} />
        </p>
        <button type="submit" disabled={sending} className={`${AUTH_BTN_PRIMARY} w-full sm:w-auto`}>
          {sending && <Loader2 size={15} className="animate-spin" aria-hidden />}
          {sending ? "Envoi en cours" : "Rejoindre la liste d’attente"}
        </button>
      </div>
    </form>
  );
}
