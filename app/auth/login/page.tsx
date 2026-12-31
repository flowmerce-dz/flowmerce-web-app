"use client";

import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertCircle, Check, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
import { loginAction } from "./actions";
import { toLoginCallback } from "@/lib/login-callback-url";
import { safeConnectCallback } from "@/lib/partners/callback";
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

const BENEFITS = [
  "Décisions proposées par l’IA",
  "Réseau anti-fraude inter-boutiques",
  "Politique de retour personnalisable",
];

function LoginAside() {
  return (
    <>
      <div>
        <p className={AUTH_ASIDE_TITLE}>Espace vendeur</p>
        <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>
          Vos réclamations, votre politique de retour et vos décisions, au même endroit.
        </p>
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
            <span className="text-[13px] leading-snug text-on-ink">{b}</span>
          </li>
        ))}
      </ul>

      <div className="mt-auto pt-8">
        <div className="mb-4 h-px bg-rule-on-ink" />
        <p className="text-[13px] text-on-ink">
          Pas encore vendeur ?{" "}
          <Link
            href="/liste-attente"
            className="rounded-control font-semibold text-paper hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-paper"
          >
            Rejoindre la liste d’attente
          </Link>
        </p>
      </div>
    </>
  );
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const registered = searchParams.get("registered");
  // Retour de /auth/nouveau-mot-de-passe après un changement réussi.
  const passwordReset = searchParams.get("reset") === "1";
  // Retour demandé avant la connexion : une demande d'autorisation partenaire
  // (lien relatif posé par /connect/authorize) ou une page du tableau de bord
  // (URL absolue posée par le proxy). Calculé à l'envoi, revalidé par loginAction.
  const rawCallback = searchParams.get("callbackUrl");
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
    const callbackUrl =
      safeConnectCallback(rawCallback) ?? toLoginCallback(rawCallback, window.location.origin);
    if (callbackUrl) fd.set("callbackUrl", callbackUrl);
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
      title="Connexion"
      subtitle="Accédez à votre espace vendeur."
      aside={<LoginAside />}
      footer={
        <>
          Pas encore de compte ?{" "}
          <Link href="/liste-attente" className={AUTH_LINK}>
            Rejoindre la liste d’attente
          </Link>
        </>
      }
    >
      {registered && (
        <p role="status" className={`mb-6 ${AUTH_NOTICE_OK}`}>
          <CheckCircle2 size={16} className="mt-px shrink-0" aria-hidden />
          Compte créé. Votre inscription est en cours de vérification.
        </p>
      )}

      {passwordReset && !error && (
        <p role="status" className={`mb-6 ${AUTH_NOTICE_OK}`}>
          <CheckCircle2 size={16} className="mt-px shrink-0" aria-hidden />
          Mot de passe modifié. Connectez-vous avec le nouveau.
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
            Email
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
            Mot de passe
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
              className={`${AUTH_INPUT} pr-11`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Masquer le mot de passe" : "Afficher le mot de passe"}
              aria-pressed={showPassword}
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-control p-1 text-faint transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {showPassword ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
            </button>
          </div>
          <p className="mt-2 text-right text-[13px]">
            <Link href="/auth/mot-de-passe-oublie" className={AUTH_LINK}>
              Mot de passe oublié ?
            </Link>
          </p>
        </div>

        <button type="submit" disabled={loading} className={`${AUTH_BTN_PRIMARY} mt-1 w-full`}>
          {loading && <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />}
          {loading ? "Connexion en cours" : "Se connecter"}
        </button>
      </form>

      {/* Compte créé depuis une boutique : souvent sans mot de passe, et sa session se ferme après 12 heures. */}
      <p className="mt-6 text-[13px] leading-relaxed text-body">
        Votre boutique est sur YouCan, Shopify ou WooCommerce ? Ouvrez Flowmerce depuis l’application
        Flowmerce de votre boutique, sans mot de passe.
      </p>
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
