"use client";

// Formulaire « Devenir partenaire ». Même construction que ContactForm ; les
// textes viennent de la page (serveur).

import { useState } from "react";
import { Check, Loader2, TriangleAlert } from "lucide-react";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const FIELD = `w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-[15px] text-ink placeholder:text-faint focus-visible:border-brand ${FOCUS}`;

const LABEL = "block text-[13px] font-semibold text-ink mb-1.5";

type Status = "idle" | "sending" | "sent" | "error";

export interface PartnerApplyTexts {
  honeypot: string;
  companyName: string;
  platformName: string;
  website: string;
  websiteHint: string;
  contactName: string;
  email: string;
  phone: string;
  optional: string;
  shopCount: string;
  technology: string;
  choose: string;
  shopCounts: { value: string; label: string }[];
  technologies: { value: string; label: string }[];
  message: string;
  messageHint: string;
  privacy: string;
  sending: string;
  send: string;
  sentTitle: string;
  sentText: string;
  sendFailed: string;
  network: string;
}

export function PartnerApplyForm({ t }: { t: PartnerApplyTexts }) {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("sending");
    setError("");

    const data = Object.fromEntries(new FormData(e.currentTarget));

    try {
      const res = await fetch("/api/partner-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(json.error ?? t.sendFailed);
        setStatus("error");
        return;
      }
      setStatus("sent");
    } catch {
      setError(t.network);
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div role="status" className="rounded-card border border-line bg-surface p-8 text-center">
        <span className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
          <Check size={20} strokeWidth={2.25} aria-hidden />
        </span>
        <h2 className="text-lg font-bold text-ink">{t.sentTitle}</h2>
        <p className="mt-2 text-[14px] text-body leading-relaxed">{t.sentText}</p>
      </div>
    );
  }

  const sending = status === "sending";

  return (
    <form onSubmit={handleSubmit} noValidate className="rounded-card border border-line bg-surface p-6 sm:p-8">
      {/* Piège à bots : invisible à l’écran, ignoré par les lecteurs d’écran. */}
      <div aria-hidden className="hidden">
        <label htmlFor="website_confirm">{t.honeypot}</label>
        <input id="website_confirm" name="website_confirm" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="companyName" className={LABEL}>{t.companyName}</label>
          <input id="companyName" name="companyName" type="text" required minLength={2} maxLength={160}
            autoComplete="organization" disabled={sending} className={FIELD} />
        </div>
        <div>
          <label htmlFor="platformName" className={LABEL}>{t.platformName}</label>
          <input id="platformName" name="platformName" type="text" required minLength={2} maxLength={160}
            disabled={sending} className={FIELD} />
        </div>
      </div>

      <div className="mt-5">
        <label htmlFor="website" className={LABEL}>{t.website}</label>
        <input id="website" name="website" type="url" required maxLength={300} autoComplete="url"
          disabled={sending} dir="ltr" placeholder="https://" className={FIELD} />
        <p className="mt-1.5 text-xs text-faint">{t.websiteHint}</p>
      </div>

      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="contactName" className={LABEL}>{t.contactName}</label>
          <input id="contactName" name="contactName" type="text" required minLength={2} maxLength={120}
            autoComplete="name" disabled={sending} className={FIELD} />
        </div>
        <div>
          <label htmlFor="email" className={LABEL}>{t.email}</label>
          <input id="email" name="email" type="email" required maxLength={200} autoComplete="email"
            disabled={sending} dir="ltr" className={FIELD} />
        </div>
      </div>

      <div className="mt-5">
        <label htmlFor="phone" className={LABEL}>
          {t.phone} <span className="font-normal text-faint">{t.optional}</span>
        </label>
        <input id="phone" name="phone" type="tel" maxLength={30} autoComplete="tel"
          disabled={sending} dir="ltr" className={FIELD} />
      </div>

      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="shopCount" className={LABEL}>{t.shopCount}</label>
          <select id="shopCount" name="shopCount" required defaultValue="" disabled={sending} className={FIELD}>
            <option value="" disabled>{t.choose}</option>
            {t.shopCounts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="technology" className={LABEL}>{t.technology}</label>
          <select id="technology" name="technology" required defaultValue="" disabled={sending} className={FIELD}>
            <option value="" disabled>{t.choose}</option>
            {t.technologies.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      </div>

      <div className="mt-5">
        <label htmlFor="message" className={LABEL}>{t.message}</label>
        <textarea id="message" name="message" required minLength={20} maxLength={4000} rows={5}
          disabled={sending} className={`${FIELD} resize-y`} />
        <p className="mt-1.5 text-xs text-faint">{t.messageHint}</p>
      </div>

      {status === "error" && (
        <p role="alert" className="mt-5 flex items-start gap-2 rounded-control border border-error px-3.5 py-3 text-[13px] text-error">
          <TriangleAlert size={16} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
          {error}
        </p>
      )}

      <p className="mt-5 text-xs text-faint">{t.privacy}</p>

      <button
        type="submit"
        disabled={sending}
        className={`mt-4 inline-flex w-full items-center justify-center gap-2 rounded-control bg-brand px-5 py-3 text-sm font-semibold text-on-brand transition-[background-color,transform] hover:bg-brand-dark active:translate-y-px disabled:opacity-60 sm:w-auto ${FOCUS}`}
      >
        {sending && <Loader2 size={16} className="animate-spin" aria-hidden />}
        {sending ? t.sending : t.send}
      </button>
    </form>
  );
}
