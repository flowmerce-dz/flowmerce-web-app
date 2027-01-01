"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { signOut } from "next-auth/react";
import { AlertCircle, AlertTriangle, Loader2 } from "lucide-react";
import {
  AUTH_BTN_GHOST,
  AUTH_BTN_PRIMARY,
  AUTH_INPUT,
  AUTH_LABEL,
} from "@/components/auth/AuthShell";
import { TermsConsent } from "@/components/legal/TermsConsent";
import type { AuthorizeRequest, LinkedStore } from "@/lib/partners/authorization";
import {
  authorizeAction,
  denyAction,
  sendCodeAction,
  verifyCodeAction,
} from "./actions";

export type ConsentView =
  | { kind: "link-session"; request: AuthorizeRequest; sessionEmail: string; linked: LinkedStore; termsRequired: boolean }
  | { kind: "session-not-linkable"; request: AuthorizeRequest; reason: "admin" | "no-vendor" | "partner-session" }
  | { kind: "login-required"; request: AuthorizeRequest }
  | { kind: "email-code"; request: AuthorizeRequest; codeSent: boolean; verified: boolean; linked: LinkedStore; termsRequired: boolean }
  | { kind: "create-account"; request: AuthorizeRequest; codeSent: boolean; verified: boolean; termsRequired: true };

const SHARED_INFO = [
  "Votre nom",
  "Votre adresse email",
  "Votre numéro de téléphone",
  "Le nom de votre boutique",
  "Votre identifiant vendeur chez la plateforme",
  "Le statut de validation de votre compte Flowmerce",
  "Une clé d’accès permettant à la plateforme de créer des liens de retour et d’ouvrir votre tableau de bord",
];

const NOT_LINKABLE: Record<"admin" | "no-vendor" | "partner-session", string> = {
  admin: "Un compte administrateur ne peut pas être lié à une plateforme.",
  "no-vendor": "Ce compte n’a pas de profil vendeur.",
  // Session ouverte par une autre plateforme : elle ne prouve pas l’identité.
  "partner-session":
    "Vous êtes connecté via une autre plateforme. Déconnectez-vous puis connectez-vous avec votre mot de passe ou un code reçu par email.",
};

const UNAVAILABLE = "Service temporairement indisponible. Réessayez.";

function initials(name: string): string {
  return name.trim().slice(0, 2).toUpperCase() || "?";
}

function Spinner({ show }: { show: boolean }) {
  return show ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null;
}

/** Adresse qui recevra l'accès : en entier, domaine en gras, avant les informations déclarées par le site. */
function StoreAddress({ address }: { address: string }) {
  const { protocol, host } = new URL(address);
  const scheme = `${protocol}//`;
  return (
    <div className="rounded-control border border-line bg-page px-4 py-3 text-[14px]">
      <p className="text-[12px] font-semibold text-body">Adresse de la boutique</p>
      <p className="break-all text-ink">
        {scheme}
        <strong className="font-bold">{host}</strong>
        {address.slice(scheme.length + host.length)}
      </p>
      <p className="mt-2 text-[13px] leading-snug text-body">
        Vérifiez cette adresse avant d’autoriser : la boutique qui s’y trouve pourra ouvrir votre compte
        Flowmerce. Si ce n’est pas la vôtre, cliquez sur « Refuser ».
      </p>
    </div>
  );
}

export function AuthorizeForm({ token, view }: { token: string; view: ConsentView }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [codeSent, setCodeSent] = useState(
    (view.kind === "email-code" || view.kind === "create-account") && view.codeSent,
  );
  const [code, setCode] = useState("");
  const termsBox = useRef<HTMLInputElement>(null);

  const { request } = view;
  const partner = request.partnerApp;
  const disabled = pending || busy !== null;
  const currentPath = `/connect/authorize?request=${encodeURIComponent(token)}`;

  function run(
    name: string,
    fn: () => Promise<{ redirectTo: string } | { error: string } | { ok: true }>,
    onOk?: () => void,
  ) {
    setError("");
    setBusy(name);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof fn>>;
      try {
        result = await fn();
      } catch {
        // Réseau coupé ou action indisponible (les actions ne redirigent jamais).
        setBusy(null);
        setError(UNAVAILABLE);
        return;
      }
      if ("redirectTo" in result) {
        // On garde l'état occupé : la page quitte Flowmerce.
        window.location.assign(result.redirectTo);
        return;
      }
      setBusy(null);
      if ("error" in result) {
        setError(result.error);
        return;
      }
      onOk?.();
    });
  }

  const authorize = () => {
    // Case affichée mais décochée : message du navigateur, et la case prend le focus.
    const box = termsBox.current;
    if (box && !box.reportValidity()) return;
    run("authorize", () => authorizeAction(token, box?.checked ? box.value : null));
  };
  const deny = () => run("deny", () => denyAction(token));
  const otherAccount = () => {
    setBusy("signout");
    void signOut({ callbackUrl: currentPath });
  };
  const sendCode = () =>
    run("send", () => sendCodeAction(token), () => {
      setCodeSent(true);
      setCode("");
    });
  const verifyCode = (e: React.FormEvent) => {
    e.preventDefault();
    run("verify", () => verifyCodeAction(token, code), () => router.refresh());
  };

  const authorizeButton = (
    <>
      {"termsRequired" in view && view.termsRequired && <TermsConsent ref={termsBox} />}
      <button type="button" onClick={authorize} disabled={disabled} className={`${AUTH_BTN_PRIMARY} w-full`}>
        <Spinner show={busy === "authorize"} />
        Autoriser
      </button>
    </>
  );
  const denyButton = (
    <button type="button" onClick={deny} disabled={disabled} className={`${AUTH_BTN_GHOST} w-full`}>
      <Spinner show={busy === "deny"} />
      Refuser
    </button>
  );
  const otherAccountButton = (
    <button type="button" onClick={otherAccount} disabled={disabled} className={`${AUTH_BTN_GHOST} w-full`}>
      Utiliser un autre compte
    </button>
  );

  const linked: LinkedStore =
    view.kind === "link-session" || view.kind === "email-code" ? view.linked : "none";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        {partner.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={partner.logoUrl}
            alt=""
            className="size-12 shrink-0 rounded-control border border-line object-contain"
          />
        ) : (
          <span
            aria-hidden
            className="flex size-12 shrink-0 items-center justify-center rounded-control bg-ink text-sm font-bold text-paper"
          >
            {initials(partner.name)}
          </span>
        )}
        <p className="text-[15px] leading-snug text-ink">
          <span className="font-bold">{partner.name}</span> souhaite connecter votre boutique à
          Flowmerce.
        </p>
      </div>

      {request.storeAddress && <StoreAddress address={request.storeAddress} />}

      <dl className="grid gap-3 rounded-control border border-line bg-page px-4 py-3 text-[14px] sm:grid-cols-3">
        <div>
          <dt className="text-[12px] font-semibold text-body">Boutique</dt>
          <dd className="break-words text-ink">{request.shopName}</dd>
        </div>
        <div>
          <dt className="text-[12px] font-semibold text-body">Email</dt>
          <dd className="break-words text-ink">{request.email}</dd>
        </div>
        <div>
          <dt className="text-[12px] font-semibold text-body">Téléphone</dt>
          <dd className="break-words text-ink">{request.phone}</dd>
        </div>
      </dl>

      <div>
        <p className="mb-2 text-[13px] font-semibold text-ink">
          Informations partagées avec {partner.name}
        </p>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-[13px] leading-snug text-body">
          {SHARED_INFO.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      </div>

      {linked !== "none" && (
        <p
          role="status"
          className="flex items-start gap-2.5 rounded-control bg-warning-soft px-3.5 py-3 text-[13px] text-warning"
        >
          <AlertTriangle size={16} className="mt-px shrink-0" aria-hidden />
          {linked === "same"
            ? `Votre boutique est déjà liée à ${partner.name}. Autoriser à nouveau remplacera la clé d’accès actuelle : les liens de retour déjà envoyés à vos clients avec l’ancienne clé ne fonctionneront plus.`
            : `Votre compte Flowmerce est déjà relié à une autre boutique ${partner.name}. Pour connecter ${request.shopName}, déconnectez d’abord cette autre boutique, depuis son application Flowmerce ou dans Flowmerce, page « Applications ». Puis rechargez cette page.`}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="flex items-start gap-2.5 rounded-control bg-error-soft px-3.5 py-3 text-[13px] text-error"
        >
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          {error}
        </p>
      )}

      {view.kind === "link-session" && (
        <>
          <p className="text-[14px] text-body">
            Connecté en tant que <span className="font-semibold text-ink">{view.sessionEmail}</span>
          </p>
          <div className="flex flex-col gap-3">
            {linked !== "other" && authorizeButton}
            {otherAccountButton}
            {denyButton}
          </div>
        </>
      )}

      {view.kind === "session-not-linkable" && (
        <>
          <p className="text-[14px] leading-relaxed text-body">
            {NOT_LINKABLE[view.reason]}
          </p>
          <div className="flex flex-col gap-3">
            {otherAccountButton}
            {denyButton}
          </div>
        </>
      )}

      {view.kind === "login-required" && (
        <>
          <p className="text-[14px] leading-relaxed text-body">
            Un compte Flowmerce existe déjà pour cette adresse. Connectez-vous pour autoriser la
            liaison.
          </p>
          <div className="flex flex-col gap-3">
            <Link
              href={`/auth/login?callbackUrl=${encodeURIComponent(currentPath)}`}
              className={`${AUTH_BTN_PRIMARY} w-full`}
            >
              Se connecter
            </Link>
            {denyButton}
          </div>
        </>
      )}

      {/* Preuve de possession de l'adresse déclarée : compte existant sans mot
          de passe (email-code) ou création de compte (create-account). Tant que
          le code n'est pas validé, aucun bouton « Autoriser ». */}
      {(view.kind === "email-code" || view.kind === "create-account") && (
        <>
          {view.kind === "create-account" && view.verified && (
            <p className="text-[14px] leading-relaxed text-body">
              Un compte Flowmerce sera créé pour {request.shopName}. Il restera en attente jusqu’à
              sa validation par notre équipe.
            </p>
          )}
          {view.verified ? (
            <div className="flex flex-col gap-3">
              {linked !== "other" && authorizeButton}
              {denyButton}
            </div>
          ) : (
            <>
              <p className="text-[14px] leading-relaxed text-body">
                {view.kind === "create-account" ? (
                  <>
                    Aucun compte Flowmerce n’existe pour{" "}
                    <span className="font-semibold text-ink">{request.email}</span>. Pour créer celui de{" "}
                    {request.shopName}, confirmez d’abord que cette adresse vous appartient avec un code
                    envoyé par email.
                  </>
                ) : (
                  <>
                    Un compte Flowmerce existe déjà pour cette adresse. Confirmez que vous en êtes le
                    titulaire avec un code envoyé par email.
                  </>
                )}
              </p>
              {codeSent && (
                <form onSubmit={verifyCode} className="flex flex-col gap-3" noValidate>
                  <div>
                    <label htmlFor="email-code" className={AUTH_LABEL}>
                      Code à 6 chiffres
                    </label>
                    <input
                      id="email-code"
                      name="code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      required
                      disabled={disabled}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                      className={AUTH_INPUT}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={disabled || code.length !== 6}
                    className={`${AUTH_BTN_PRIMARY} w-full`}
                  >
                    <Spinner show={busy === "verify"} />
                    Valider
                  </button>
                </form>
              )}
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  onClick={sendCode}
                  disabled={disabled}
                  className={`${codeSent ? AUTH_BTN_GHOST : AUTH_BTN_PRIMARY} w-full`}
                >
                  <Spinner show={busy === "send"} />
                  {codeSent ? "Renvoyer un code" : "Recevoir un code par email"}
                </button>
                {denyButton}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
