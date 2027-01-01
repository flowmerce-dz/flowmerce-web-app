"use client";

import { useState } from "react";
import { Check, Loader2, TriangleAlert } from "lucide-react";
import { PrivacyLink } from "@/components/layout/PrivacyLink";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const FIELD = `w-full min-h-12 rounded-control border border-edge bg-paper px-3.5 py-2.5 text-md text-ink placeholder:text-muted focus-visible:outline-offset-0 disabled:cursor-not-allowed disabled:opacity-55 ${FOCUS}`;

const LABEL = "block text-sm font-semibold text-ink mb-2";

type Status = "idle" | "sending" | "sent" | "error";

export function ContactForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("sending");
    setError("");

    const data = Object.fromEntries(new FormData(e.currentTarget));

    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(json.error ?? "Envoi impossible. Réessayez dans quelques minutes.");
        setStatus("error");
        return;
      }
      setStatus("sent");
    } catch {
      setError("Impossible de contacter le serveur. Vérifiez votre connexion.");
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div
        role="status"
        className="rounded-card border border-rule bg-paper p-8"
      >
        <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-paper-2 text-success">
          <Check size={20} strokeWidth={2.25} aria-hidden />
        </span>
        <h2 className="text-title">Message envoyé</h2>
        <p className="mt-2 text-ink-2">
          Nous répondons directement à l’adresse que vous avez indiquée, en général
          sous un jour ouvré.
        </p>
      </div>
    );
  }

  const sending = status === "sending";

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="rounded-card border border-rule bg-paper p-6 sm:p-10"
    >
      {/* Piège à bots : invisible à l’écran, ignoré par les lecteurs d’écran. */}
      <div aria-hidden className="hidden">
        <label htmlFor="website">Ne pas remplir</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="name" className={LABEL}>
            Nom
          </label>
          <input
            id="name"
            name="name"
            type="text"
            required
            minLength={2}
            maxLength={120}
            autoComplete="name"
            disabled={sending}
            className={FIELD}
          />
        </div>

        <div>
          <label htmlFor="email" className={LABEL}>
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            maxLength={200}
            autoComplete="email"
            disabled={sending}
            className={FIELD}
          />
        </div>
      </div>

      <div className="mt-5">
        <label htmlFor="shop" className={LABEL}>
          Boutique <span className="font-normal text-muted">(facultatif)</span>
        </label>
        <input
          id="shop"
          name="shop"
          type="text"
          maxLength={200}
          autoComplete="organization"
          disabled={sending}
          className={FIELD}
        />
        <p className="mt-2 text-sm text-muted">
          Le nom ou l’adresse de votre boutique, si vous en avez une.
        </p>
      </div>

      <div className="mt-5">
        <label htmlFor="message" className={LABEL}>
          Message
        </label>
        <textarea
          id="message"
          name="message"
          required
          minLength={20}
          maxLength={4000}
          rows={6}
          disabled={sending}
          className={`${FIELD} resize-y`}
        />
        <p className="mt-2 text-sm text-muted">20 caractères minimum.</p>
      </div>

      {status === "error" && (
        <p
          role="alert"
          className="mt-5 flex items-start gap-2 rounded-control border border-error px-3.5 py-3 text-sm text-error"
        >
          <TriangleAlert size={16} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
          {error}
        </p>
      )}

      <p className="mt-8 text-sm text-ink-2">
        Ces informations servent à vous répondre.{" "}
        <PrivacyLink
          className={`rounded-control font-semibold text-accent underline decoration-1 underline-offset-4 hover:text-accent-hover ${FOCUS}`}
        />
      </p>

      <button
        type="submit"
        disabled={sending}
        className={`mt-4 inline-flex h-12 w-full items-center justify-center gap-2 rounded-control bg-accent px-6 text-md font-semibold text-accent-ink transition-[background-color,transform] duration-(--dur-short) hover:bg-accent-hover active:translate-y-px disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto ${FOCUS}`}
      >
        {sending && <Loader2 size={16} className="animate-spin" aria-hidden />}
        {sending ? "Envoi en cours" : "Envoyer le message"}
      </button>
    </form>
  );
}
