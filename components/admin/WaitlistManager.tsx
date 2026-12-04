"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Clock, ListTodo, Loader2, Mail, Plus, UserPlus, X } from "lucide-react";
import { formatDate } from "@/lib/utils";
import { SUGGESTED_CATEGORIES } from "@/lib/vendor-categories";
import type { InvitationStatus } from "@/lib/services/invitation";

export type WaitlistRow = {
  id:          string;
  name:        string;
  shopName:    string;
  phone:       string;
  email:       string;
  createdAt:   string;
  convertedAt: string | null;
  userId:      string | null;
  invitation:  InvitationStatus | null;
};

type FormValues = {
  name:        string;
  email:       string;
  companyName: string;
  phone:       string;
  address:     string;
  website:     string;
  categories:  string[];
};

const EMPTY_FORM: FormValues = {
  name: "", email: "", companyName: "", phone: "", address: "", website: "", categories: [],
};

type Notice = { tone: "success" | "warning" | "error"; text: string };

const INVITATION_LABELS: Record<InvitationStatus, string> = {
  PENDING:  "Invitation envoyée",
  EXPIRED:  "Invitation expirée",
  ACCEPTED: "Compte activé",
};

const INPUT =
  "w-full rounded-lg border border-rule px-3 py-2 text-sm text-ink focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/25";
const LABEL = "mb-1 block text-xs font-semibold text-ink-2";
const BTN_PRIMARY =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-paper transition-colors hover:bg-accent disabled:opacity-50";
const BTN_GHOST =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-rule bg-paper px-3 py-1.5 text-xs font-semibold text-ink-2 transition-colors hover:bg-paper-2 disabled:opacity-50";

export function WaitlistManager({ rows }: { rows: WaitlistRow[] }) {
  const router = useRouter();
  const [modal, setModal] = useState<{ entryId: string | null; values: FormValues } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [resending, setResending] = useState<string | null>(null);

  const converted = rows.filter((r) => r.convertedAt).length;

  function openFromEntry(row: WaitlistRow) {
    setNotice(null);
    setModal({
      entryId: row.id,
      values: { ...EMPTY_FORM, name: row.name, email: row.email, companyName: row.shopName, phone: row.phone },
    });
  }

  function openBlank() {
    setNotice(null);
    setModal({ entryId: null, values: EMPTY_FORM });
  }

  async function resend(row: WaitlistRow) {
    if (!row.userId) return;
    setResending(row.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/accounts/${row.userId}/invitation`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      setNotice(
        res.ok
          ? { tone: "success", text: `Nouvelle invitation envoyée à ${row.email}.` }
          : { tone: "error", text: json.error ?? "Envoi impossible." },
      );
      router.refresh();
    } catch {
      setNotice({ tone: "error", text: "Erreur de connexion au serveur." });
    } finally {
      setResending(null);
    }
  }

  return (
    <>
      <div className="bg-paper border-b border-rule px-4 sm:px-6 py-3 sticky top-0 z-10">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-ink">Liste d’attente</h1>
            <p className="text-xs text-muted mt-0.5">
              {rows.length} demande{rows.length !== 1 ? "s" : ""}, {converted} convertie
              {converted !== 1 ? "s" : ""}.
            </p>
          </div>
          <button type="button" onClick={openBlank} className={BTN_PRIMARY}>
            <Plus size={13} aria-hidden />
            Nouveau compte
          </button>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 space-y-3.5">
        {notice && (
          <p
            role={notice.tone === "error" ? "alert" : "status"}
            className={`rounded-lg border px-3.5 py-2.5 text-xs ${
              notice.tone === "success"
                ? "border-success/25 bg-success/8 text-success-hover"
                : notice.tone === "warning"
                  ? "border-warning/25 bg-warning/8 text-warning"
                  : "border-error/25 bg-error/8 text-error"
            }`}
          >
            {notice.text}
          </p>
        )}

        {rows.length === 0 ? (
          <div className="bg-paper rounded-lg border border-dashed border-rule py-12 text-center">
            <ListTodo size={24} className="mx-auto text-edge mb-2" aria-hidden />
            <p className="text-sm font-medium text-muted">Aucune demande</p>
            <p className="text-xs text-muted mt-1">
              Les inscriptions à la liste d’attente apparaîtront ici.
            </p>
          </div>
        ) : (
          <div className="bg-paper border border-rule rounded-lg overflow-x-auto">
            <table className="w-full min-w-175">
              <thead className="bg-paper-2 border-b border-rule">
                <tr>
                  {["Nom", "Boutique", "Téléphone", "Email", "Date", "Statut", ""].map((col) => (
                    <th
                      key={col}
                      className="text-left text-xs font-semibold text-muted px-5 py-3"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {rows.map((row) => (
                  <tr key={row.id} className="hover:bg-paper-2 transition-colors">
                    <td className="px-5 py-3.5 text-sm font-medium text-ink">{row.name}</td>
                    <td className="px-5 py-3.5 text-sm text-ink-2">{row.shopName}</td>
                    <td className="px-5 py-3.5 text-sm text-ink-2 tabular-nums whitespace-nowrap">{row.phone}</td>
                    <td className="px-5 py-3.5 text-sm text-ink-2">{row.email}</td>
                    <td className="px-5 py-3.5 text-sm text-muted tabular-nums">{formatDate(row.createdAt)}</td>
                    <td className="px-5 py-3.5">
                      {row.convertedAt ? (
                        <>
                          <span className="inline-flex items-center gap-1 rounded border border-success/25 bg-success/8 px-2 py-0.5 text-xs font-medium text-success">
                            <CheckCircle2 size={10} aria-hidden />
                            Converti le {formatDate(row.convertedAt)}
                          </span>
                          {row.invitation && (
                            <p
                              className={`mt-1 text-xs ${
                                row.invitation === "EXPIRED" ? "text-error" : "text-muted"
                              }`}
                            >
                              {INVITATION_LABELS[row.invitation]}
                            </p>
                          )}
                        </>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded border border-warning/25 bg-warning/8 px-2 py-0.5 text-xs font-medium text-warning">
                          <Clock size={10} aria-hidden />
                          Non converti
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap">
                      {!row.convertedAt ? (
                        <button type="button" onClick={() => openFromEntry(row)} className={BTN_PRIMARY}>
                          <UserPlus size={13} aria-hidden />
                          Créer le compte
                        </button>
                      ) : row.userId && row.invitation !== "ACCEPTED" ? (
                        <button
                          type="button"
                          onClick={() => resend(row)}
                          disabled={resending === row.id}
                          className={BTN_GHOST}
                        >
                          {resending === row.id ? (
                            <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden />
                          ) : (
                            <Mail size={13} aria-hidden />
                          )}
                          Renvoyer l’invitation
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {modal && (
        <CreateAccountModal
          entryId={modal.entryId}
          initial={modal.values}
          onClose={() => setModal(null)}
          onCreated={(email, invitationSent) => {
            setModal(null);
            setNotice(
              invitationSent
                ? { tone: "success", text: `Compte créé. Invitation envoyée à ${email}.` }
                : {
                    tone: "warning",
                    text: `Compte créé, mais l’email d’invitation n’a pas pu être envoyé à ${email}. Utilisez « Renvoyer l’invitation ».`,
                  },
            );
            router.refresh();
          }}
        />
      )}
    </>
  );
}

function CreateAccountModal({
  entryId,
  initial,
  onClose,
  onCreated,
}: {
  entryId: string | null;
  initial: FormValues;
  onClose: () => void;
  onCreated: (email: string, invitationSent: boolean) => void;
}) {
  const [values, setValues] = useState<FormValues>(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const set = (key: keyof Omit<FormValues, "categories">) =>
    (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [key]: e.target.value }));

  const toggleCategory = (value: string) =>
    setValues((v) => ({
      ...v,
      categories: v.categories.includes(value)
        ? v.categories.filter((c) => c !== value)
        : [...v.categories, value],
    }));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/admin/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, ...(entryId ? { waitlistEntryId: entryId } : {}) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          json.details?.length > 0
            ? json.details.map((d: { path: string[]; message: string }) => `${d.path.join(".")} : ${d.message}`).join(" ; ")
            : json.error ?? "Création impossible.",
        );
        return;
      }
      onCreated(values.email, json.invitationSent !== false);
    } catch {
      setError("Erreur de connexion au serveur.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-ink/40 flex items-center justify-center z-50 px-4">
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-account-title"
        className="bg-paper rounded-xl shadow-lg w-full max-w-lg border border-rule max-h-[90dvh] overflow-y-auto"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-rule">
          <div>
            <h3 id="create-account-title" className="text-sm font-semibold text-ink">
              {entryId ? "Créer le compte" : "Nouveau compte"}
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Le marchand recevra un email pour définir son mot de passe (lien valable 48 h).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="text-muted hover:text-ink-2 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 grid gap-3.5 sm:grid-cols-2">
          {error && (
            <p role="alert" className="sm:col-span-2 rounded-lg border border-error/25 bg-error/8 px-3 py-2 text-xs text-error">
              {error}
            </p>
          )}
          <div>
            <label htmlFor="acc-name" className={LABEL}>Nom complet</label>
            <input id="acc-name" required minLength={2} value={values.name} onChange={set("name")} className={INPUT} />
          </div>
          <div>
            <label htmlFor="acc-email" className={LABEL}>Email</label>
            <input id="acc-email" type="email" required value={values.email} onChange={set("email")} className={INPUT} />
          </div>
          <div>
            <label htmlFor="acc-company" className={LABEL}>Nom de la boutique</label>
            <input id="acc-company" required minLength={2} value={values.companyName} onChange={set("companyName")} className={INPUT} />
          </div>
          <div>
            <label htmlFor="acc-phone" className={LABEL}>Téléphone</label>
            <input id="acc-phone" type="tel" required minLength={8} value={values.phone} onChange={set("phone")} className={INPUT} />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="acc-address" className={LABEL}>Adresse</label>
            <input id="acc-address" required minLength={3} value={values.address} onChange={set("address")} className={INPUT} />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="acc-website" className={LABEL}>
              Site web <span className="font-normal text-muted">(facultatif)</span>
            </label>
            <input id="acc-website" type="url" placeholder="https://" value={values.website} onChange={set("website")} className={INPUT} />
          </div>
          <fieldset className="sm:col-span-2 m-0 border-0 p-0">
            <legend className={LABEL}>Catégories de produits</legend>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {SUGGESTED_CATEGORIES.map((cat) => {
                const active = values.categories.includes(cat.value);
                return (
                  <button
                    key={cat.value}
                    type="button"
                    onClick={() => toggleCategory(cat.value)}
                    aria-pressed={active}
                    className={`rounded-lg border px-2 py-2 text-xs font-semibold transition-colors ${
                      active
                        ? "border-accent/60 bg-accent/8 text-accent"
                        : "border-rule text-ink-2 hover:border-accent/25"
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </div>

        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-rule">
          <button type="button" onClick={onClose} className={BTN_GHOST}>
            Annuler
          </button>
          <button
            type="submit"
            disabled={loading || values.categories.length === 0}
            className={BTN_PRIMARY}
          >
            {loading && <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden />}
            Créer et inviter
          </button>
        </div>
      </form>
    </div>
  );
}
