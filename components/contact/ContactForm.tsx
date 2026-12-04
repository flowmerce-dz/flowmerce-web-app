"use client";

import { useState } from "react";
import { Check, Loader2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const FIELD = `w-full min-h-12 rounded-control border border-edge bg-paper px-3.5 py-2.5 text-md text-ink placeholder:text-muted focus-visible:outline-offset-0 disabled:cursor-not-allowed disabled:opacity-55 ${FOCUS}`;

const LABEL = "block text-sm font-semibold text-ink mb-2";

type Status = "idle" | "sending" | "sent" | "error";

export function ContactForm() {
  const t = useTranslations("contact.form");
  const tErrors = useTranslations("contact.errors");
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
        setError(json.error ?? tErrors("sendFailed"));
        setStatus("error");
        return;
      }
      setStatus("sent");
    } catch {
      setError(tErrors("network"));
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
        <h2 className="text-title">{t("sentTitle")}</h2>
        <p className="mt-2 text-ink-2">{t("sentText")}</p>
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
        <label htmlFor="website">{t("honeypot")}</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="name" className={LABEL}>
            {t("name")}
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
            {t("email")}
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
          {t("shop")} <span className="font-normal text-muted">{t("optional")}</span>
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
        <p className="mt-2 text-sm text-muted">{t("shopHint")}</p>
      </div>

      <div className="mt-5">
        <label htmlFor="message" className={LABEL}>
          {t("message")}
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
        <p className="mt-2 text-sm text-muted">{t("messageHint")}</p>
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

      <button
        type="submit"
        disabled={sending}
        className={`mt-8 inline-flex h-12 w-full items-center justify-center gap-2 rounded-control bg-accent px-6 text-md font-semibold text-accent-ink transition-[background-color,transform] duration-(--dur-short) hover:bg-accent-hover active:translate-y-px disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto ${FOCUS}`}
      >
        {sending && <Loader2 size={16} className="animate-spin" aria-hidden />}
        {sending ? t("sending") : t("send")}
      </button>
    </form>
  );
}
