"use client";

// Ligne d'une société de livraison (dashboard vendeur) : logo (ou vignette
// neutre, components/delivery/CarrierLogo), statut, compte
// connecté (identifiants masqués), formulaire de connexion ou de
// modification, déconnexion après confirmation.
//
// Rendue dans la liste de la page /dashboard/delivery : un <li> par
// transporteur, séparés par un trait. Le détail et le formulaire s'ouvrent
// dans la ligne, alignés sous le nom (après la vignette du logo).
//
// Transporteur masqué du catalogue (`available: false`) : la page ne rend sa
// ligne que s'il est encore connecté, et « Déconnecter » est la seule action.
//
// Les identifiants saisis partent vers l'action serveur et ne reviennent
// jamais : la réponse ne contient qu'un succès ou un message d'erreur.

import { useState, useTransition } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { BTN_GHOST, BTN_PRIMARY } from "@/components/dashboard/ui";
import type { DeliveryProvider, DeliveryProviderInfo } from "@/lib/delivery/providers";
import type { DeliveryDisplayField } from "@/lib/delivery/types";
import { DELIVERY_FORM_FIELDS } from "./forms";
import { CarrierLogo } from "./CarrierLogo";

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

const SPIN = "animate-spin motion-reduce:animate-none";

const BADGE = "inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold";
const BADGE_SUCCESS = `${BADGE} bg-success-soft text-success`;
const BADGE_WARNING = `${BADGE} bg-warning-soft text-warning`;
const BADGE_NEUTRAL = `${BADGE} bg-page text-body`;

/** Retrait du détail sous le nom : vignette (44px) + espace (16px). */
const INDENT = "sm:pl-15";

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
  const retired = !info.available;
  const Fields = DELIVERY_FORM_FIELDS[provider];
  const idPrefix = `delivery-${provider.toLowerCase()}`;
  const formId = `${idPrefix}-form`;
  const titleId = `${idPrefix}-title`;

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
        `Déconnecter ${info.label} ? Les identifiants enregistrés seront supprimés de Flowmerce.${
          retired ? " Ses colis ne seront plus suivis et vous ne pourrez pas le reconnecter." : ""
        }`,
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

  return (
    <div className="px-5 py-5 sm:px-6">
      {/* En-tête : logo, nom, statut ; « Connecter » à droite tant que rien n'est ouvert. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
        <CarrierLogo logo={info.logo} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 id={titleId} className="text-[15px] font-semibold text-ink">
              {info.label}
            </h2>
            <span
              className={needsReconnect ? BADGE_WARNING : connected ? BADGE_SUCCESS : BADGE_NEUTRAL}
            >
              {needsReconnect ? (retired ? "Accès refusé" : "À reconnecter") : connected ? "Connecté" : "Non connecté"}
            </span>
          </div>
          <p className="mt-1 text-[13px] leading-snug text-body">
            {!retired
              ? info.description
              : needsReconnect
                ? "N'est plus proposé à la connexion."
                : "N'est plus proposé à la connexion. Vos colis restent suivis tant que vous ne le déconnectez pas."}
          </p>
        </div>
        {!connected && !retired && !formOpen && (
          <button
            type="button"
            onClick={openForm}
            aria-expanded={false}
            aria-controls={formId}
            className={`${BTN_GHOST} col-start-2 mt-3 justify-self-start whitespace-nowrap sm:col-start-3 sm:mt-0`}
          >
            Connecter
          </button>
        )}
      </div>

      {connected && !formOpen && (
        <div className={`mt-4 ${INDENT}`}>
          {integration.unreadable ? (
            <p role="alert" className="flex items-start gap-2 text-[13px] text-warning">
              <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
              Les identifiants enregistrés ne peuvent plus être lus.
              {!retired && " Saisissez-les de nouveau avec « Modifier »."}
            </p>
          ) : (
            <>
              {integration.needsReconnect && (
                <p
                  role="alert"
                  className="mb-3 flex items-start gap-2 rounded-control bg-warning-soft px-3 py-2.5 text-[13px] leading-relaxed text-warning"
                >
                  <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
                  <span>
                    {retired ? `${info.label} : la` : `Reconnectez ${info.label} : la`} clé API a été
                    refusée lors de la vérification d&apos;une réclamation. Les nouvelles réclamations
                    ne sont plus vérifiées.
                    {!retired && " Saisissez une nouvelle clé avec « Modifier »."}
                  </span>
                </p>
              )}
              <dl className="m-0 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] text-[13px] sm:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)]">
                <dt className="border-b border-line py-2 pr-6 text-body">Compte</dt>
                <dd
                  dir="auto"
                  className="m-0 min-w-0 truncate border-b border-line py-2 font-semibold text-ink"
                >
                  {integration.accountName ?? "—"}
                </dd>
                {integration.fields.map((f) => (
                  <div key={f.label} className="contents">
                    <dt className="border-b border-line py-2 pr-6 text-body">{f.label}</dt>
                    <dd className="m-0 min-w-0 break-all border-b border-line py-2 font-mono text-[12px] text-ink">
                      {f.value}
                    </dd>
                  </div>
                ))}
                {integration.verifiedAt && (
                  <>
                    <dt className="border-b border-line py-2 pr-6 text-body">Vérifié le</dt>
                    <dd className="m-0 border-b border-line py-2 tabular-nums text-ink">
                      {fmtDateTime(integration.verifiedAt)}
                    </dd>
                  </>
                )}
                {integration.tracking !== "unsupported" && (
                  <>
                    <dt className="py-2 pr-6 text-body">Suivi automatique des colis</dt>
                    <dd className="m-0 py-2">
                      {integration.tracking === "active" ? (
                        <span className={BADGE_SUCCESS}>Actif</span>
                      ) : integration.tracking === "outdated" ? (
                        <span className={BADGE_WARNING}>À réactiver : adresse de suivi mise à jour</span>
                      ) : (
                        <span className={BADGE_WARNING}>Suivi automatique indisponible</span>
                      )}
                    </dd>
                  </>
                )}
              </dl>
            </>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {!retired && !integration.unreadable &&
              (integration.tracking === "unavailable" || integration.tracking === "outdated") && (
                <button
                  type="button"
                  onClick={onEnableTracking}
                  disabled={pending}
                  className={`${BTN_PRIMARY} whitespace-nowrap`}
                >
                  {pending && <Loader2 size={14} className={SPIN} aria-hidden />}
                  Activer le suivi automatique
                </button>
              )}
            {!retired && (
              <button type="button" onClick={openForm} disabled={pending} className={BTN_GHOST}>
                Modifier
              </button>
            )}
            <button type="button" onClick={onDisconnect} disabled={pending} className={BTN_GHOST}>
              {pending && <Loader2 size={14} className={SPIN} aria-hidden />}
              Déconnecter
            </button>
          </div>
        </div>
      )}

      {formOpen && (
        <form
          id={formId}
          onSubmit={onSubmit}
          className={`mt-4 max-w-xl space-y-4 ${INDENT}`}
          autoComplete="off"
        >
          <Fields idPrefix={idPrefix} disabled={pending} choices={choices} />

          {error && (
            <p role="alert" className="text-[13px] font-medium text-error">
              {error}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending} className={BTN_PRIMARY}>
              {pending && <Loader2 size={14} className={SPIN} aria-hidden />}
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
        <p role="alert" className={`mt-3 text-[13px] font-medium text-error ${INDENT}`}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className={`mt-3 text-[13px] font-medium text-success ${INDENT}`}>
          {notice}
        </p>
      )}
    </div>
  );
}

