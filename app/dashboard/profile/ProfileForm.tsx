"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { BTN_PRIMARY, Card, CardTitle, FIELD } from "@/components/dashboard/ui";
import { CategoryPicker } from "@/components/vendor/CategoryPicker";
import { CATEGORIES_REQUIRED_MESSAGE, SUGGESTED_CATEGORIES } from "@/lib/vendor-categories";
import type { ProfileFieldErrors } from "@/lib/services/vendor-profile";

type Values = {
  companyName: string;
  phone: string;
  address: string;
  website: string;
  categories: string[];
};

type TextField = Exclude<keyof Values, "categories">;

type Status =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string };

const LABEL = "mb-1.5 block text-[13px] font-semibold text-ink";
const FIELD_ERROR = "mt-1.5 text-xs font-medium text-error";
const INVALID = "border-error-line";

const LABELS = new Map<string, string>(SUGGESTED_CATEGORIES.map((c) => [c.value, c.label]));

const FIELDS: {
  key: TextField;
  label: string;
  type: "text" | "tel" | "url";
  autoComplete: string;
  optional?: boolean;
  placeholder?: string;
  wide?: boolean;
}[] = [
  { key: "companyName", label: "Nom de la boutique", type: "text", autoComplete: "organization" },
  { key: "phone", label: "Téléphone", type: "tel", autoComplete: "tel" },
  { key: "address", label: "Adresse", type: "text", autoComplete: "street-address", wide: true },
  { key: "website", label: "Site web", type: "url", autoComplete: "url", optional: true, placeholder: "https://", wide: true },
];

export function ProfileForm({
  email,
  initial,
  ruleCategories,
}: {
  email: string;
  initial: Values;
  /** Catégories qui portent une règle dans la politique de retour. */
  ruleCategories: string[];
}) {
  const router = useRouter();
  const [values, setValues] = useState<Values>(initial);
  const [saved, setSaved] = useState<Values>(initial);
  const [errors, setErrors] = useState<ProfileFieldErrors>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const saving = status.kind === "saving";

  // Règles de la politique de retour que l'enregistrement supprimerait.
  const lostRules =
    values.categories.length === 0
      ? []
      : values.categories.length === 1
        ? ruleCategories
        : ruleCategories.filter((c) => !values.categories.includes(c));

  function update<K extends keyof Values>(key: K, value: Values[K]) {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    if (status.kind !== "saving") setStatus({ kind: "idle" });
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (values.categories.length === 0) {
      setErrors((err) => ({ ...err, categories: CATEGORIES_REQUIRED_MESSAGE }));
      document.getElementById("profile-categories")?.focus();
      return;
    }

    setStatus({ kind: "saving" });
    setErrors({});
    try {
      const res = await fetch("/api/vendors/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const json = await res.json().catch(() => ({}));

      if (res.ok) {
        const next: Values = { ...json.profile, website: json.profile?.website ?? "" };
        setValues(next);
        setSaved(next);
        setStatus({ kind: "saved" });
        router.refresh();
        return;
      }
      if (res.status === 400 && json.fieldErrors) {
        const fieldErrors = json.fieldErrors as ProfileFieldErrors;
        setErrors(fieldErrors);
        setStatus(
          fieldErrors.form
            ? { kind: "error", message: fieldErrors.form }
            : { kind: "error", message: "Certains champs sont à corriger." },
        );
        const first = (["companyName", "phone", "address", "website", "categories"] as const).find(
          (k) => fieldErrors[k],
        );
        if (first) document.getElementById(first === "categories" ? "profile-categories" : `profile-${first}`)?.focus();
        return;
      }
      setStatus({
        kind: "error",
        message: json.error ?? "Enregistrement impossible. Réessayez dans un instant.",
      });
    } catch {
      setStatus({
        kind: "error",
        message: "Connexion au serveur impossible. Vérifiez votre réseau, vos modifications sont conservées.",
      });
    }
  }

  const dirty = JSON.stringify(values) !== JSON.stringify(saved);

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <Card>
        <CardTitle>Boutique</CardTitle>
        <div className="grid gap-5 sm:grid-cols-2">
          {FIELDS.map((f) => {
            const error = errors[f.key];
            const id = `profile-${f.key}`;
            return (
              <div key={f.key} className={f.wide ? "sm:col-span-2" : undefined}>
                <label htmlFor={id} className={LABEL}>
                  {f.label}
                  {f.optional && <span className="font-normal text-body"> (facultatif)</span>}
                </label>
                <input
                  id={id}
                  name={f.key}
                  type={f.type}
                  autoComplete={f.autoComplete}
                  placeholder={f.placeholder}
                  required={!f.optional}
                  value={values[f.key]}
                  onChange={(e) => update(f.key, e.target.value)}
                  disabled={saving}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${id}-error` : undefined}
                  className={`${FIELD} ${error ? INVALID : ""}`}
                />
                {error && (
                  <p id={`${id}-error`} className={FIELD_ERROR}>
                    {error}
                  </p>
                )}
              </div>
            );
          })}

          <div className="sm:col-span-2">
            <p className={LABEL} id="profile-email-label">
              Email de connexion
            </p>
            <p aria-labelledby="profile-email-label" className="text-[14px] text-ink">
              {email}
            </p>
            <p className="mt-1 text-xs text-body">Pour le modifier, contactez-nous.</p>
          </div>
        </div>
      </Card>

      <Card>
        <CategoryPicker
          id="profile-categories"
          legend="Catégories de produits"
          hint="Les catégories que vous vendez. Elles servent à vos règles de retour par catégorie."
          value={values.categories}
          onChange={(next) => update("categories", next)}
          error={errors.categories}
          disabled={saving}
        />
        {lostRules.length > 0 && (
          <p className="mt-4 rounded-control bg-warning-soft px-3.5 py-3 text-[13px] text-warning">
            {values.categories.length === 1
              ? "Avec une seule catégorie, vos règles de retour par catégorie seront supprimées à l’enregistrement."
              : `Les règles de retour liées à ${lostRules
                  .map((c) => LABELS.get(c) ?? c)
                  .join(", ")} seront supprimées à l’enregistrement.`}
          </p>
        )}
      </Card>

      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={saving} className={BTN_PRIMARY}>
          {saving && <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden />}
          {saving ? "Enregistrement" : "Enregistrer"}
        </button>

        <div aria-live="polite" className="min-w-0 text-[13px]">
          {status.kind === "saved" && !dirty && (
            <p role="status" className="inline-flex items-center gap-1.5 font-medium text-success">
              <CheckCircle2 size={15} aria-hidden />
              Profil enregistré.
            </p>
          )}
        </div>
      </div>

      {status.kind === "error" && (
        <p
          role="alert"
          className="flex items-start gap-2.5 rounded-control border border-error-line bg-error-soft px-3.5 py-3 text-[13px] text-error"
        >
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          <span>{status.message}</span>
        </p>
      )}
    </form>
  );
}
