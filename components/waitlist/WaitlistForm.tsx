"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { AUTH_BTN_PRIMARY, AUTH_INPUT, AUTH_LABEL, AUTH_LINK } from "@/components/auth/AuthShell";

type Status = "idle" | "sending" | "sent";

export function WaitlistForm() {
  const t = useTranslations("waitlist.form");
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
        setError(json.error ?? t("errorDefault"));
        setStatus("idle");
        return;
      }
      setStatus("sent");
    } catch {
      setError(t("network"));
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
          <p className="text-[15px] font-semibold text-ink">{t("sentTitle")}</p>
          <p className="mt-1 text-[14px] leading-relaxed text-body">{t("sentText")}</p>
        </div>
        <Link href="/" className={AUTH_LINK}>
          {t("backToSite")}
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
        <label htmlFor="fm_hp">{t("honeypot")}</label>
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
          className={AUTH_INPUT}
        />
      </div>
      <div>
        <label htmlFor="shopName" className={AUTH_LABEL}>
          {t("shopName")}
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
            {t("phone")}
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
            {t("email")}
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
        <button type="submit" disabled={sending} className={`${AUTH_BTN_PRIMARY} w-full sm:w-auto`}>
          {sending && <Loader2 size={15} className="animate-spin" aria-hidden />}
          {sending ? t("sending") : t("submit")}
        </button>
      </div>
    </form>
  );
}
