"use client";

import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertCircle, Check, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { loginAction } from "./actions";
import {
  AuthShell,
  AUTH_ASIDE_TEXT,
  AUTH_ASIDE_TITLE,
  AUTH_BTN_PRIMARY,
  AUTH_INPUT,
  AUTH_LABEL,
  AUTH_LINK,
  AUTH_NOTICE_ERROR,
  AUTH_NOTICE_OK,
} from "@/components/auth/AuthShell";

// `key` : clé de traduction sous `auth.login.benefits`.
const BENEFITS = ["ai", "network", "policy"] as const;

function LoginAside() {
  const t = useTranslations("auth.login");
  return (
    <>
      <div>
        <p className={AUTH_ASIDE_TITLE}>{t("asideTitle")}</p>
        <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>{t("asideText")}</p>
      </div>

      <ul className="mt-8 flex flex-col gap-3 list-none p-0">
        {BENEFITS.map((b) => (
          <li key={b} className="flex items-start gap-2.5">
            <span
              aria-hidden
              className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-rule-on-ink"
            >
              <Check size={10} strokeWidth={3} className="text-paper" />
            </span>
            <span className="text-[13px] leading-snug text-on-ink">{t(`benefits.${b}`)}</span>
          </li>
        ))}
      </ul>

      <div className="mt-auto pt-8">
        <div className="mb-4 h-px bg-rule-on-ink" />
        <p className="text-[13px] text-on-ink">
          {t("notVendorYet")}{" "}
          <Link
            href="/liste-attente"
            className="rounded-control font-semibold text-paper hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-paper"
          >
            {t("joinWaitlist")}
          </Link>
        </p>
      </div>
    </>
  );
}

function LoginForm() {
  const t = useTranslations("auth");
  const router = useRouter();
  const searchParams = useSearchParams();
  const registered = searchParams.get("registered");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ email: "", password: "" });
  const [showPassword, setShowPassword] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    const fd = new FormData();
    fd.set("email", form.email);
    fd.set("password", form.password);
    const result = await loginAction(fd);

    setLoading(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    router.push(result.redirectTo ?? "/dashboard");
    router.refresh();
  };

  return (
    <AuthShell
      title={t("login.title")}
      subtitle={t("login.subtitle")}
      aside={<LoginAside />}
      footer={
        <>
          {t("login.noAccount")}{" "}
          <Link href="/liste-attente" className={AUTH_LINK}>
            {t("login.joinWaitlist")}
          </Link>
        </>
      }
    >
      {registered && (
        <p role="status" className={`mb-6 ${AUTH_NOTICE_OK}`}>
          <CheckCircle2 size={16} className="mt-px shrink-0" aria-hidden />
          {t("login.registered")}
        </p>
      )}

      {error && (
        <p role="alert" className={`mb-6 ${AUTH_NOTICE_ERROR}`}>
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          {error}
        </p>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
        <div>
          <label htmlFor="email" className={AUTH_LABEL}>
            {t("email")}
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            disabled={loading}
            value={form.email}
            onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
            className={AUTH_INPUT}
          />
        </div>

        <div>
          <label htmlFor="password" className={AUTH_LABEL}>
            {t("password")}
          </label>
          <div className="relative">
            <input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              required
              autoComplete="current-password"
              disabled={loading}
              value={form.password}
              onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
              className={`${AUTH_INPUT} pe-11`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? t("hidePassword") : t("showPassword")}
              aria-pressed={showPassword}
              className="absolute end-3 top-1/2 -translate-y-1/2 rounded-control p-1 text-faint transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {showPassword ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
            </button>
          </div>
        </div>

        <button type="submit" disabled={loading} className={`${AUTH_BTN_PRIMARY} mt-1 w-full`}>
          {loading && <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />}
          {loading ? t("login.submitting") : t("login.submit")}
        </button>
      </form>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
