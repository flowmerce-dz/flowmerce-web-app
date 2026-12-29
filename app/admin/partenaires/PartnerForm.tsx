"use client";

import { useActionState } from "react";
import Link from "next/link";
import { acceptApplicationAction, createPartnerAction, updatePartnerAction, type PartnerFormState } from "./actions";

type Defaults = {
  name: string;
  contactEmail: string;
  website: string;
  logoUrl: string;
  redirectUris: string[];
};

/** partnerId : modification ; applicationId : acceptation d'une candidature ; sinon création. */
type Props = { partnerId?: string; applicationId?: string; defaults?: Defaults };

type TextField = "name" | "contactEmail" | "website" | "logoUrl";

const INPUT =
  "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent/60";
const LABEL = "block text-xs font-medium text-ink-2 mb-1";

export function PartnerForm({ partnerId, applicationId, defaults }: Props) {
  const action = partnerId
    ? updatePartnerAction.bind(null, partnerId)
    : applicationId
      ? acceptApplicationAction.bind(null, applicationId)
      : createPartnerAction;
  const [state, formAction, pending] = useActionState<PartnerFormState, FormData>(action, null);
  const fe = state?.fieldErrors ?? {};
  const isEdit = Boolean(partnerId);

  // Erreur de champ reliée par aria-describedby (id stable `pf-<champ>-error`).
  const errorId = (name: TextField | "redirectUris") => `pf-${name}-error`;

  const field = (name: TextField, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label htmlFor={`pf-${name}`} className={LABEL}>{label}</label>
      <input
        id={`pf-${name}`}
        name={name}
        defaultValue={defaults ? defaults[name] : ""}
        aria-invalid={fe[name] ? true : undefined}
        aria-describedby={fe[name] ? errorId(name) : undefined}
        className={INPUT}
        {...props}
      />
      {fe[name] && <p id={errorId(name)} className="text-xs text-error mt-1">{fe[name]}</p>}
    </div>
  );

  return (
    <form action={formAction} className="space-y-3">
      <div className="grid sm:grid-cols-2 gap-3">
        {field("name", "Nom de l'application", { required: true, maxLength: 120 })}
        {field("contactEmail", "E-mail de contact", { type: "email", required: true })}
        {field("website", "Site web (facultatif)", { type: "url", placeholder: "https://" })}
        {field("logoUrl", "URL du logo (facultatif, https)", { type: "url", placeholder: "https://" })}
      </div>
      <div>
        <label htmlFor="pf-redirectUris" className={LABEL}>
          Adresses de redirection (une par ligne, 10 maximum)
        </label>
        <textarea
          id="pf-redirectUris"
          name="redirectUris"
          rows={3}
          required
          defaultValue={defaults?.redirectUris.join("\n") ?? ""}
          aria-invalid={fe.redirectUris ? true : undefined}
          aria-describedby={fe.redirectUris ? errorId("redirectUris") : undefined}
          className={INPUT}
          placeholder="https://application.example/callback"
        />
        {fe.redirectUris && (
          <p id={errorId("redirectUris")} className="text-xs text-error mt-1">{fe.redirectUris}</p>
        )}
      </div>

      {state?.error && (
        <p role="alert" className="text-xs text-error bg-error-soft border border-error-line rounded-lg px-3 py-2">
          {state.error}
        </p>
      )}
      {isEdit && state?.success && (
        <p role="status" className="text-xs text-success bg-success-soft border border-success-line rounded-lg px-3 py-2">
          Modifications enregistrées.
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        className="inline-flex items-center gap-1.5 bg-brand text-on-brand px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-brand-dark disabled:opacity-50 transition-colors"
      >
        {pending ? "…" : isEdit ? "Enregistrer" : applicationId ? "Accepter et inviter le partenaire" : "Créer l'application"}
      </button>

      {!isEdit && state?.success && state.partnerId && (
        <p role="status" className="text-xs text-success bg-success-soft border border-success-line rounded-lg px-3 py-2">
          Application créée, sans secret.{" "}
          <Link href={`/admin/partenaires/${state.partnerId}`} className="font-semibold underline">
            Ouvrez sa fiche pour envoyer l&apos;invitation
          </Link>
          {" "}: le secret se génère ensuite dans l&apos;espace partenaire.
        </p>
      )}
    </form>
  );
}
