"use client";

// Carte d'une société de livraison (dashboard vendeur) : statut, compte
// connecté (identifiants masqués), formulaire de connexion ou de
// modification, déconnexion après confirmation.
//
// Les identifiants saisis partent vers l'action serveur et ne reviennent
// jamais : la réponse ne contient qu'un succès ou un message d'erreur.

import { useState, useTransition } from "react";
import { AlertTriangle, ChevronRight, Loader2, Truck } from "lucide-react";
import { BTN_GHOST, BTN_PRIMARY, Card, FOCUS } from "@/components/dashboard/ui";
import type { DeliveryProvider, DeliveryProviderInfo } from "@/lib/delivery/providers";
import type { DeliveryDisplayField } from "@/lib/delivery/types";
import { DELIVERY_FORM_FIELDS } from "./forms";

export type DeliveryActionResult = { ok: true } | { ok: false; error: string };

export interface DeliveryIntegrationSummary {
  accountName: string | null;
  fields: DeliveryDisplayField[];
  verifiedAt: string | null;
  unreadable: boolean;
  /** Clé refusée par le transporteur depuis la connexion. */
  needsReconnect: boolean;
  /** Suivi automatique des colis (webhooks). */
  tracking: "active" | "unavailable" | "outdated" | "unsupported";
}

const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Algiers" });

export function DeliveryProviderCard({
  provider,
  info,
  integration,
  connectAction,
  disconnectAction,
  enableTrackingAction,
  choices,
}: {
  provider: DeliveryProvider;
  info: DeliveryProviderInfo;
  /** Choix du formulaire calculés par le serveur (ex. sociétés Ecotrack). */
  choices?: ReadonlyArray<{ value: string; label: string }>;
  integration: DeliveryIntegrationSummary | null;
  connectAction: (provider: string, formData: FormData) => Promise<DeliveryActionResult>;
  disconnectAction: (provider: string) => Promise<DeliveryActionResult>;
  enableTrackingAction: (provider: string) => Promise<DeliveryActionResult>;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const connected = integration !== null;
  const needsReconnect = connected && (integration.needsReconnect || integration.unreadable);
  const Fields = DELIVERY_FORM_FIELDS[provider];
  const idPrefix = `delivery-${provider.toLowerCase()}`;

  const openForm = () => {
    setError(null);
    setNotice(null);
    setFormOpen(true);
  };

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const formData = new FormData(form);
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await connectAction(provider, formData).catch(
        (): DeliveryActionResult => ({ ok: false, error: "Une erreur est survenue. Réessayez." }),
      );
      if (res.ok) {
        form.reset();
        setFormOpen(false);
        setNotice(`${info.label} est connecté.`);
      } else {
        setError(res.error);
      }
    });
  };

  const onEnableTracking = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await enableTrackingAction(provider).catch(
        (): DeliveryActionResult => ({ ok: false, error: "Une erreur est survenue. Réessayez." }),
      );
      if (res.ok) setNotice("Suivi automatique activé.");
      else setError(res.error);
    });
  };

  const onDisconnect = () => {
    if (
      !confirm(
        `Déconnecter ${info.label} ? Les identifiants enregistrés seront supprimés de Flowmerce.`,
      )
    )
      return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await disconnectAction(provider).catch(
        (): DeliveryActionResult => ({ ok: false, error: "Une erreur est survenue. Réessayez." }),
      );
      if (res.ok) {
        setFormOpen(false);
        setNotice(`${info.label} est déconnecté.`);
      } else {
        setError(res.error);
      }
    });
  };

  const header = (
    <span className="flex items-center gap-3.5">
      <span
        aria-hidden
        className="flex size-10 shrink-0 items-center justify-center rounded-control bg-brand-soft text-brand-ink"
      >
        <Truck size={18} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-ink">{info.label}</span>
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              needsReconnect
                ? "bg-warning-soft text-warning"
                : connected
                  ? "bg-success-soft text-success"
                  : "bg-page text-body"
            }`}
          >
            {needsReconnect ? "À reconnecter" : connected ? "Connecté" : "Non connecté"}
          </span>
        </span>
        <span className="mt-0.5 block text-[12px] text-body">{info.description}</span>
      </span>
    </span>
  );

  return (
    <Card>
      {/* Non connecté et formulaire fermé : toute la carte ouvre le formulaire. */}
      {!connected && !formOpen ? (
        <button
          type="button"
          onClick={openForm}
          aria-expanded={false}
          className={`group flex w-full items-center gap-3 rounded-control ${FOCUS}`}
        >
          <span className="min-w-0 flex-1">{header}</span>
          <ChevronRight
            size={16}
            aria-hidden
            className="shrink-0 text-faint transition-colors group-hover:text-brand-ink"
          />
        </button>
      ) : (
        header
      )}

      {connected && !formOpen && (
        <div className="mt-5">
          {integration.unreadable ? (
            <p role="alert" className="flex items-start gap-2 text-[13px] text-warning">
              <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
              Les identifiants enregistrés ne peuvent plus être lus. Saisissez-les de nouveau avec
              « Modifier ».
            </p>
          ) : (
            <>
            {integration.needsReconnect && (
              <p role="alert" className="mb-3 flex items-start gap-2 text-[13px] text-warning">
                <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
                Reconnectez {info.label} : la clé API a été refusée lors de la vérification d&apos;une
                réclamation. Les nouvelles réclamations ne sont plus vérifiées. Saisissez une nouvelle
                clé avec « Modifier ».
              </p>
            )}
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-control border border-line px-4 py-3 text-[13px]">
              <dt className="text-body">Compte</dt>
              <dd dir="auto" className="m-0 min-w-0 truncate font-semibold text-ink">
                {integration.accountName ?? "—"}
              </dd>
              {integration.fields.map((f) => (
                <div key={f.label} className="contents">
                  <dt className="text-body">{f.label}</dt>
                  <dd className="m-0 min-w-0 break-all font-mono text-[12px] text-ink">{f.value}</dd>
                </div>
              ))}
              {integration.verifiedAt && (
                <>
                  <dt className="text-body">Vérifié le</dt>
                  <dd className="m-0 text-ink">{fmtDateTime(integration.verifiedAt)}</dd>
                </>
              )}
            </dl>
            </>
          )}

          {!integration.unreadable && integration.tracking !== "unsupported" && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
              <span className="text-body">Suivi automatique des colis :</span>
              {integration.tracking === "active" ? (
                <span className="inline-flex items-center rounded-full bg-success-soft px-2.5 py-1 text-[11px] font-semibold text-success">
                  Actif
                </span>
              ) : integration.tracking === "outdated" ? (
                <span className="inline-flex items-center rounded-full bg-warning-soft px-2.5 py-1 text-[11px] font-semibold text-warning">
                  À réactiver : adresse de suivi mise à jour
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full bg-warning-soft px-2.5 py-1 text-[11px] font-semibold text-warning">
                  Suivi automatique indisponible
                </span>
              )}
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {!integration.unreadable && (integration.tracking === "unavailable" || integration.tracking === "outdated") && (
              <button type="button" onClick={onEnableTracking} disabled={pending} className={BTN_PRIMARY}>
                {pending && <Loader2 size={14} className="animate-spin" aria-hidden />}
                Activer le suivi automatique
              </button>
            )}
            <button type="button" onClick={openForm} disabled={pending} className={BTN_GHOST}>
              Modifier
            </button>
            <button type="button" onClick={onDisconnect} disabled={pending} className={BTN_GHOST}>
              {pending && <Loader2 size={14} className="animate-spin" aria-hidden />}
              Déconnecter
            </button>
          </div>
        </div>
      )}

      {formOpen && (
        <form onSubmit={onSubmit} className="mt-5 space-y-4" autoComplete="off">
          <Fields idPrefix={idPrefix} disabled={pending} choices={choices} />

          {error && (
            <p role="alert" className="text-[13px] font-medium text-error">
              {error}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending} className={BTN_PRIMARY}>
              {pending && <Loader2 size={14} className="animate-spin" aria-hidden />}
              {pending ? "Vérification…" : "Enregistrer"}
            </button>
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setError(null);
              }}
              disabled={pending}
              className={BTN_GHOST}
            >
              Annuler
            </button>
          </div>
        </form>
      )}

      {error && !formOpen && (
        <p role="alert" className="mt-3 text-[13px] font-medium text-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-[13px] font-medium text-success">
          {notice}
        </p>
      )}
    </Card>
  );
}
