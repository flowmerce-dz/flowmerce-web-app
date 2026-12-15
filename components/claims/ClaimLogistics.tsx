"use client";

// components/claims/ClaimLogistics.tsx — Flowmerce
//
// Section « Logistique » du détail d'une réclamation, quel que soit le
// transporteur du colis d'origine : boutons d'action (seulement les opérations
// que ce transporteur permet, d'après ses `capabilities`), fenêtre de
// confirmation (avant tout appel de création), puis opérations créées — n° de
// suivi, statut logistique, historique des états.
//
// Étapes manuelles (ce que le transporteur ne fait pas, ex. remboursement chez
// Yalidine) : enregistrées « à faire », puis confirmées par le marchand avec
// le bouton de l'étape (« Remboursement effectué », « Produit reçu »).
//
// Le serveur revérifie tout (lib/delivery/operations.ts) : cette interface ne
// fait que proposer. Les boutons sont verrouillés pendant l'envoi, et le
// serveur garantit de toute façon une seule création et une seule confirmation.
//
// Transporteur qui laisse choisir le bureau (NOEST, `deliveryMode.desks`) : le
// stop desk demande un bureau de la wilaya du colis d'origine ; le serveur
// revérifie le code. Colis créé mais pas encore validé chez le transporteur :
// bouton « Relancer la validation » (la création n'est jamais rejouée).

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Loader2, RotateCw, Search, Truck, X } from "lucide-react";
import type { DeliveryManualStep, DeliveryOperationType } from "@prisma/client";
import { BTN_GHOST, BTN_PRIMARY, Card, CardTitle, FIELD } from "@/components/dashboard/ui";
import type { ClaimLogistics } from "@/lib/delivery/logistic-status";
import type { ClaimLogisticsView, OperationView } from "@/lib/delivery/logistics-view";
import type { OperationDraft, OperationRecipient } from "@/lib/delivery/operations";
import type { CatalogProduct } from "@/lib/delivery/types";
import {
  confirmManualStepAction,
  createLogisticsAction,
  prepareLogisticsAction,
  retryValidationAction,
  searchCatalogAction,
} from "@/app/dashboard/claims/[claimId]/logistics-actions";

const ACTION_LABELS: Record<DeliveryOperationType, string> = {
  EXCHANGE:      "Créer l’échange",
  REFUND:        "Créer le remboursement",
  REPAIR_PICKUP: "Récupérer le produit",
  REPAIR_RESEND: "Renvoyer au client",
};

/** Opération faite par le marchand (aucun colis créé chez le transporteur). */
const MANUAL_ACTION_LABELS: Partial<Record<DeliveryOperationType, string>> = {
  REFUND:        "Rembourser le client",
  REPAIR_PICKUP: "Démarrer la réparation",
};

/** Bouton de confirmation d'une étape manuelle. */
const MANUAL_CONFIRM_LABELS: Record<DeliveryManualStep, string> = {
  REFUND_PAID:      "Remboursement effectué",
  PRODUCT_RECEIVED: "Produit reçu",
};

const MANUAL_TODO: Record<DeliveryManualStep, string> = {
  REFUND_PAID:      "À faire : remboursez le client vous-même, puis confirmez ici.",
  PRODUCT_RECEIVED: "À faire : le client vous envoie le produit. Confirmez sa réception ici pour pouvoir le renvoyer réparé.",
};

/**
 * Texte « à faire » d'une étape manuelle. Échange suivi d'une étape « Produit
 * reçu » (NOEST) : le transporteur ne confirme pas le retour de l'ancien
 * produit, c'est le marchand qui le fait.
 */
const manualTodo = (step: DeliveryManualStep, type: DeliveryOperationType): string =>
  type === "EXCHANGE" && step === "PRODUCT_RECEIVED"
    ? "À faire : quand l’ancien produit vous revient, confirmez sa réception ici."
    : MANUAL_TODO[step];

const MANUAL_DONE: Record<DeliveryManualStep, string> = {
  REFUND_PAID:      "Remboursement effectué",
  PRODUCT_RECEIVED: "Produit reçu",
};

const AMOUNT_LABELS: Record<DeliveryOperationType, string> = {
  EXCHANGE:      "Montant encaissé auprès du client à la livraison",
  REFUND:        "Montant rendu au client par le livreur",
  REPAIR_PICKUP: "Montant",
  REPAIR_RESEND: "Montant encaissé auprès du client à la livraison",
};

const amountHint = (type: DeliveryOperationType, provider: string): string => {
  switch (type) {
    case "EXCHANGE":      return "Ajoutez une éventuelle différence de prix.";
    case "REFUND":        return `Déduit de votre solde ${provider}. Si le client paie les frais, vous pouvez les retrancher.`;
    case "REPAIR_PICKUP": return "Récupération seule : aucun montant.";
    case "REPAIR_RESEND": return "Par exemple, les frais de renvoi si le client les paie.";
  }
};

const TONE: Record<ClaimLogistics["tone"], string> = {
  neutral: "bg-page text-body ring-1 ring-line",
  info:    "bg-brand-soft text-brand-ink",
  warning: "bg-warning-soft text-warning",
  success: "bg-success-soft text-success",
  danger:  "bg-error-soft text-error",
};

const LOGISTIC_LABEL: Record<string, { label: string; cls: string }> = {
  CREATED:     { label: "Opération créée",   cls: TONE.info },
  IN_PROGRESS: { label: "En cours",          cls: TONE.info },
  COMPLETED:   { label: "Terminé",           cls: TONE.success },
  FAILED:      { label: "Échec de livraison", cls: TONE.danger },
};

/**
 * Badge du statut logistique. Remboursement et récupération en échec : aucun
 * colis n'allait vers le client, ce n'est pas un « échec de livraison ».
 */
const logisticLabel = (status: string | null, type: DeliveryOperationType) =>
  status === "FAILED" && (type === "REFUND" || type === "REPAIR_PICKUP")
    ? { label: "Récupération échouée", cls: TONE.danger }
    : LOGISTIC_LABEL[status ?? "CREATED"];

const fmtDa = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} DA`;
const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Algiers" });

export function LogisticsBadge({ status }: { status: ClaimLogistics }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${TONE[status.tone]}`}>
      <Truck size={10} aria-hidden className="mr-1" />
      {status.label}
    </span>
  );
}

const actionLabel = (type: DeliveryOperationType, manual: boolean) =>
  (manual ? MANUAL_ACTION_LABELS[type] : undefined) ?? ACTION_LABELS[type];

export function ClaimLogistics({ claimId, view }: { claimId: string; view: ClaimLogisticsView }) {
  const [dialog, setDialog] = useState<DeliveryOperationType | null>(null);
  const provider = view.providerName ?? "le transporteur";

  return (
    <Card>
      <CardTitle>
        <Truck size={14} className="mr-2 inline-block -translate-y-px text-faint" aria-hidden />
        Logistique{view.providerName ? ` ${view.providerName}` : ""}
        {view.status && <span className="ml-2 align-middle"><LogisticsBadge status={view.status} /></span>}
      </CardTitle>

      {view.actions.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {view.actions.map((type) => (
            <button key={type} type="button" className={BTN_PRIMARY} onClick={() => setDialog(type)}>
              {actionLabel(type, view.manualActions.includes(type))}
            </button>
          ))}
        </div>
      )}

      {view.operations.length === 0 ? (
        <p className="text-[13px] text-body">
          Aucune opération pour cette réclamation.
        </p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {view.operations.map((op) => <OperationItem key={op.id} claimId={claimId} op={op} provider={provider} />)}
        </ul>
      )}

      {dialog && (
        <ConfirmDialog
          claimId={claimId}
          type={dialog}
          catalogSearch={view.catalogSearch}
          provider={provider}
          stopdesk={view.stopdeskOnly}
          onClose={() => setDialog(null)}
        />
      )}
    </Card>
  );
}

/** Bouton d'une étape manuelle, avec une confirmation en deux temps. */
function ManualConfirm({ claimId, op }: { claimId: string; op: OperationView & { manualStep: DeliveryManualStep } }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const confirm = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const res = await confirmManualStepAction(claimId, op.id)
      .catch(() => ({ ok: false as const, error: "Une erreur est survenue. Réessayez." }));
    setSending(false);
    inFlight.current = false;
    if (!res.ok) setError(res.error);
    else setAsking(false);
    router.refresh();
  };

  return (
    <div className="mt-3">
      {asking ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-ink">Confirmer « {MANUAL_CONFIRM_LABELS[op.manualStep]} » ? Ce n’est pas annulable.</span>
          <button type="button" className={BTN_PRIMARY} onClick={confirm} disabled={sending}>
            {sending && <Loader2 size={14} className="animate-spin" aria-hidden />}
            Oui, confirmer
          </button>
          <button type="button" className={BTN_GHOST} onClick={() => setAsking(false)} disabled={sending}>Annuler</button>
        </div>
      ) : (
        <button type="button" className={BTN_PRIMARY} onClick={() => setAsking(true)}>
          <CheckCircle2 size={14} aria-hidden />
          {MANUAL_CONFIRM_LABELS[op.manualStep]}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-[12px] text-error">{error}</p>}
    </div>
  );
}

/** Relance de la seule validation d'un colis déjà créé chez le transporteur. */
function RetryValidation({ claimId, operationId }: { claimId: string; operationId: string }) {
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const retry = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const res = await retryValidationAction(claimId, operationId)
      .catch(() => ({ ok: false as const, error: "Une erreur est survenue. Réessayez." }));
    setSending(false);
    inFlight.current = false;
    if (!res.ok) setError(res.error);
    router.refresh();
  };

  return (
    <div className="mt-3">
      <button type="button" className={BTN_GHOST} onClick={retry} disabled={sending}>
        {sending ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <RotateCw size={14} aria-hidden />}
        {sending ? "Validation…" : "Relancer la validation"}
      </button>
      {error && <p role="alert" className="mt-2 text-[12px] text-error">{error}</p>}
    </div>
  );
}

function OperationItem({ claimId, op, provider }: { claimId: string; op: OperationView; provider: string }) {
  const manual = op.manualStep;
  const status =
    op.uncertain ? { label: "Statut incertain", cls: TONE.warning }
    : op.requestStatus === "PENDING" ? { label: "Création en cours", cls: TONE.neutral }
    : op.requestStatus === "FAILED" ? { label: "Création échouée", cls: TONE.danger }
    // Colis en échec : l'étape du marchand qui devait suivre n'a plus lieu d'être.
    : manual && !op.manualConfirmedAt && op.logisticStatus === "FAILED" ? logisticLabel(op.logisticStatus, op.type)
    : manual ? (op.manualConfirmedAt ? { label: MANUAL_DONE[manual], cls: TONE.success } : { label: "À faire par vous", cls: TONE.warning })
    : logisticLabel(op.logisticStatus, op.type);
  const failed = op.logisticStatus === "FAILED";
  const stepDone = !manual && op.type === "REPAIR_PICKUP" && op.logisticStatus === "COMPLETED";

  return (
    <li className="rounded-control border border-line px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] font-semibold text-ink">{op.typeLabel}</p>
        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${status.cls}`}>
          {stepDone ? "Produit revenu chez vous" : status.label}
        </span>
      </div>

      {op.requestStatus === "FAILED" && op.errorMessage && (
        <p role="alert" className="mt-2 flex items-start gap-2 text-[12px] text-error">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          {op.errorMessage}
        </p>
      )}
      {op.requestStatus === "CREATED" && op.errorMessage && (
        <p role="alert" className="mt-2 flex items-start gap-2 text-[12px] text-warning">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          {op.errorMessage}
        </p>
      )}
      {op.canRetryValidation && <RetryValidation claimId={claimId} operationId={op.id} />}
      {op.uncertain && (
        <p role="status" className="mt-2 text-[12px] text-warning">
          {op.uncertainNote ?? (
            <>
              Statut incertain, vérification en cours. L’opération est recherchée chez {provider} : elle
              sera rattachée si elle y existe, sans être recréée.
            </>
          )}
        </p>
      )}
      {manual && op.requestStatus === "CREATED" && !op.manualConfirmedAt && !failed && (
        <p className="mt-2 text-[12px] text-body">{manualTodo(manual, op.type)}</p>
      )}
      {manual && op.canConfirm && <ManualConfirm claimId={claimId} op={{ ...op, manualStep: manual }} />}

      <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12px]">
        <dt className="text-body">{op.type === "REFUND" ? "Rendu au client" : "Encaissé"}</dt>
        <dd className="m-0 tabular-nums text-ink">{fmtDa(op.amount)}</dd>
        {(!manual || op.parcels.length > 0) && (
          <>
            <dt className="text-body">Frais</dt>
            <dd className="m-0 text-ink">
              {op.feePayer === "VENDOR" ? "À votre charge" : "À la charge du client"}
              {op.deliveryPrice != null && ` · livraison ${fmtDa(op.deliveryPrice)}`}
              {op.returnPrice != null && ` · retour ${fmtDa(op.returnPrice)}`}
            </dd>
          </>
        )}
        <dt className="text-body">Créée le</dt>
        <dd className="m-0 text-ink">{fmtDateTime(op.createdAt)}</dd>
        {op.manualConfirmedAt && (
          <>
            <dt className="text-body">Confirmée le</dt>
            <dd className="m-0 text-ink">{fmtDateTime(op.manualConfirmedAt)}</dd>
          </>
        )}
      </dl>

      {op.parcels.length > 0 && (
        <ul className="m-0 mt-3 list-none space-y-2 p-0">
          {op.parcels.map((p) => (
            <li key={`${p.role}-${p.trackingNumber ?? ""}`} className="rounded-control bg-page px-3 py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-[12px]">
                <span className="text-body">
                  {p.roleLabel}
                  {p.trackingNumber && <span className="ml-2 font-mono text-ink">{p.trackingNumber}</span>}
                </span>
                <span className="font-semibold text-ink" title={p.rawStateName ?? undefined}>
                  {p.stateLabel || "En attente du premier état"}
                  {p.unknownState && <span className="ml-1 font-normal text-faint">(état {provider})</span>}
                  {p.isReturn && p.role === "NEW" && <span className="ml-1 text-error">· en retour</span>}
                </span>
              </div>
              {p.events.length > 0 && (
                <details className="mt-1.5">
                  <summary className="cursor-pointer text-[11px] text-faint">
                    Historique des états ({p.events.length})
                  </summary>
                  <ol className="m-0 mt-1.5 list-none space-y-1 p-0">
                    {p.events.map((e, i) => (
                      <li key={i} className="flex justify-between gap-3 text-[11px]">
                        <span className="text-ink">{e.label}</span>
                        <span className="shrink-0 tabular-nums text-faint">{fmtDateTime(e.occurredAt)}</span>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {op.requestStatus === "CREATED" && !manual && op.parcels.length === 0 && (
        <p className="mt-2 text-[12px] text-faint">{provider} n’a pas renvoyé de n° de colis : suivi automatique impossible.</p>
      )}
    </li>
  );
}

const RECIPIENT_FIELDS: { key: keyof OperationRecipient; label: string; max: number }[] = [
  { key: "firstName", label: "Prénom",    max: 100 },
  { key: "lastName",  label: "Nom",       max: 100 },
  { key: "phone",     label: "Téléphone", max: 20 },
  { key: "address",   label: "Adresse",   max: 255 },
];

type ProductChoice =
  | { kind: "original"; productId: string }
  | { kind: "catalog"; product: CatalogProduct };

function ConfirmDialog({
  claimId,
  type,
  catalogSearch,
  provider,
  stopdesk,
  onClose,
}: {
  claimId: string;
  type: DeliveryOperationType;
  /** Le transporteur propose un catalogue : recherche d'un autre produit. */
  catalogSearch: boolean;
  /** Nom du transporteur, pour les textes. */
  provider: string;
  /** Les colis créés partent en point relais. */
  stopdesk: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<OperationDraft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [feePayer, setFeePayer] = useState<"VENDOR" | "CUSTOMER">("VENDOR");
  const [amount, setAmount] = useState("0");
  const [quantity, setQuantity] = useState("1");
  const [recipient, setRecipient] = useState<OperationRecipient | null>(null);
  const [mode, setMode] = useState<"HOME" | "STOP_DESK" | null>(null);
  /** Bureau choisi (code transporteur), quand le transporteur propose ses bureaux. */
  const [station, setStation] = useState("");
  const [choice, setChoice] = useState<ProductChoice | null>(null);
  const [keyword, setKeyword] = useState("");
  const [results, setResults] = useState<CatalogProduct[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const started = useRef(false);
  const inFlight = useRef(false);

  // Chargement unique à l'ouverture (le colis est relu chez le transporteur).
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    prepareLogisticsAction(claimId, type)
      .then((res) => {
        if (!res.ok) {
          setLoadError(res.error);
          return;
        }
        setDraft(res.draft);
        setFeePayer(res.draft.defaultFeePayer);
        setAmount(String(res.draft.amounts[res.draft.defaultFeePayer]));
        if (res.draft.preselectedProductId) setChoice({ kind: "original", productId: res.draft.preselectedProductId });
        if (res.draft.recipient) setRecipient(res.draft.recipient);
        if (res.draft.deliveryMode) {
          setMode(res.draft.deliveryMode.value);
          setStation(res.draft.deliveryMode.desk ?? "");
        }
      })
      .catch(() => setLoadError("Une erreur est survenue. Réessayez."))
      .finally(() => setLoading(false));
  }, [claimId, type]);

  // Frais estimés selon le mode choisi, quand le transporteur le propose.
  const feesFor = (m: "HOME" | "STOP_DESK" | null) =>
    draft?.deliveryMode && m ? draft.deliveryMode.fees[m] : draft?.estimatedFees ?? null;
  const estimatedFees = feesFor(mode);

  const changePayer = (payer: "VENDOR" | "CUSTOMER") => {
    setFeePayer(payer);
    // Montant fixe (le transporteur n'encaisse rien) : il ne bouge pas.
    if (!draft || !draft.amountEditable) return;
    // Échange payé par le client : montant prérempli = frais du mode choisi.
    setAmount(String(type === "EXCHANGE" && payer === "CUSTOMER" ? feesFor(mode) ?? 0 : draft.amounts[payer]));
  };

  const changeMode = (next: "HOME" | "STOP_DESK") => {
    setMode(next);
    if (type === "EXCHANGE" && feePayer === "CUSTOMER" && draft?.amountEditable) setAmount(String(feesFor(next) ?? 0));
  };

  const runSearch = async () => {
    setSearching(true);
    setSearchError(null);
    const res = await searchCatalogAction(claimId, keyword).catch(() => null);
    setSearching(false);
    if (!res) return setSearchError("Une erreur est survenue. Réessayez.");
    if (!res.ok) return setSearchError(res.error);
    setResults(res.products);
  };

  const amountValue = Number(amount.replace(",", "."));
  const quantityValue = Number(quantity);
  // Échange, et remboursement / renvoi quand le transporteur le laisse choisir
  // (`productChoice`) : un produit du colis doit être choisi, jamais tout le colis.
  const productChoice = type === "EXCHANGE" || !!draft?.productChoice;
  const productOk = !productChoice || choice !== null;
  const manual = draft?.manualStep ?? null;
  // Étape du marchand APRÈS le colis (ex. Ecotrack : enlèvement, puis remboursement par vous).
  const followUp = draft?.followUpStep ?? null;
  // Bureaux proposés (NOEST) : le stop desk exige un bureau choisi.
  const desks = draft?.deliveryMode?.desks;
  const deskChoice = !manual && !!desks && mode === "STOP_DESK";
  const stationOk = !deskChoice || station !== "";
  const recipientOk = !recipient || Object.values(recipient).every((v) => typeof v === "string" && v.trim() !== "");
  const canSubmit =
    !!draft && !submitting && productOk && recipientOk && stationOk && Number.isFinite(amountValue) && amountValue >= 0
    && (type !== "EXCHANGE" || (Number.isInteger(quantityValue) && quantityValue >= 1 && quantityValue <= 20));

  const submit = async () => {
    if (!canSubmit || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setSubmitError(null);
    const res = await createLogisticsAction(claimId, {
      type,
      amount:         type === "REPAIR_PICKUP" ? 0 : amountValue,
      feePayer,
      productId:      choice?.kind === "original" ? choice.productId : null,
      catalogProduct: choice?.kind === "catalog" ? choice.product : null,
      quantity:       type === "EXCHANGE" ? quantityValue : undefined,
      recipient:      manual ? null : recipient,
      deliveryMode:   manual ? null : mode,
      stationCode:    deskChoice ? station : null,
    }).catch(() => ({ ok: false as const, error: "Une erreur est survenue. Réessayez." }));
    setSubmitting(false);
    inFlight.current = false;
    router.refresh();
    if (!res.ok) {
      setSubmitError(res.error);
      return;
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-ink/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="logistics-op-title"
        className="my-auto w-full max-w-lg rounded-xl border border-line bg-surface shadow-lg"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div>
            <h3 id="logistics-op-title" className="text-sm font-semibold text-ink">{actionLabel(type, !!manual)}</h3>
            <p className="mt-0.5 text-xs text-body">
              {manual ? `${provider} n’intervient pas : vous faites cette étape vous-même.` : `Rien n’est créé chez ${provider} avant votre confirmation.`}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" disabled={submitting} className="text-faint transition-colors hover:text-body">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {loading && (
            <p role="status" className="flex items-center gap-2 text-[13px] text-body">
              <Loader2 size={14} className="animate-spin" aria-hidden />
              Lecture du colis chez {provider}…
            </p>
          )}
          {loadError && (
            <p role="alert" className="flex items-start gap-2 text-[13px] font-medium text-error">
              <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
              {loadError}
            </p>
          )}

          {draft && manual && (
            <p className="rounded-control bg-page px-3 py-2 text-[12px] text-body">
              L’étape sera enregistrée « à faire ». Une fois {manual === "REFUND_PAID" ? "le client remboursé" : "le produit reçu"},
              confirmez-la avec le bouton « {MANUAL_CONFIRM_LABELS[manual]} ».
            </p>
          )}

          {draft && manual === "PRODUCT_RECEIVED" && draft.customerShips && (
            <p className="rounded-control bg-page px-3 py-2 text-[12px] text-body">
              Le client sera prévenu par e-mail et Telegram : il vous envoie lui-même le produit, avec le
              transporteur de son choix, et les frais d’envoi sont à sa charge. {provider} n’intervient pas.
            </p>
          )}

          {draft && followUp === "REFUND_PAID" && (
            <p className="rounded-control bg-page px-3 py-2 text-[12px] text-body">
              Le livreur {provider} récupère le produit chez le client ; il ne rend aucun argent.
              Remboursez ensuite le client vous-même, puis confirmez avec le bouton
              « {MANUAL_CONFIRM_LABELS.REFUND_PAID} ».
            </p>
          )}

          {draft && followUp === "PRODUCT_RECEIVED" && type === "EXCHANGE" && (
            <p className="rounded-control bg-page px-3 py-2 text-[12px] text-body">
              Le livreur {provider} livre le nouveau produit et reprend l’ancien. {provider} ne
              confirme pas son retour chez vous : quand vous l’avez reçu, confirmez avec le bouton
              « {MANUAL_CONFIRM_LABELS.PRODUCT_RECEIVED} ».
            </p>
          )}

          {draft && !manual && stopdesk && (type === "EXCHANGE" || type === "REPAIR_RESEND") && (
            <p className="rounded-control bg-page px-3 py-2 text-[12px] text-body">
              Colis en point relais : celui où le client avait retiré sa commande.
              {type === "EXCHANGE" && " Le client y rapporte l’ancien produit au retrait."}
            </p>
          )}

          {draft && (
            <>
              {(type === "EXCHANGE" || type === "REPAIR_RESEND" || (type === "REFUND" && draft.productChoice)) && (
                <fieldset>
                  <legend className="mb-2 block text-xs font-semibold text-ink">
                    {type === "EXCHANGE" ? "Produit à envoyer" : type === "REFUND" ? "Produit récupéré" : "Produit renvoyé"}
                  </legend>
                  {type !== "EXCHANGE" && draft.productChoice && !draft.preselectedProductId && (
                    <p className="mb-2 text-[12px] text-body">
                      Le produit réclamé n’a pas été retrouvé avec certitude dans le colis : choisissez-le.
                    </p>
                  )}
                  {type !== "EXCHANGE" && !draft.productChoice ? (
                    <p className="text-[13px] text-ink">
                      {draft.products.find((p) => p.productId === draft.preselectedProductId)?.name ?? "Produit réclamé"}
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {draft.products.map((p) => (
                        <label key={p.productId} className="flex items-center gap-2 text-[13px] text-ink">
                          <input
                            type="radio"
                            name="logistics-product"
                            checked={choice?.kind === "original" && choice.productId === p.productId}
                            onChange={() => setChoice({ kind: "original", productId: p.productId })}
                          />
                          {p.name ?? p.productId}
                          {p.sku && <span className="font-mono text-[11px] text-faint">{p.sku}</span>}
                          {p.productId === draft.preselectedProductId && <span className="text-[11px] text-faint">(réclamé)</span>}
                        </label>
                      ))}
                      {type === "EXCHANGE" && choice?.kind === "catalog" && (
                        <p className="text-[13px] font-semibold text-ink">
                          Catalogue : {choice.product.name ?? choice.product.productId}
                        </p>
                      )}
                      {type === "EXCHANGE" && catalogSearch && (
                        <>
                          <div className="mt-2 flex gap-2">
                            <input
                              type="search"
                              value={keyword}
                              onChange={(e) => setKeyword(e.target.value)}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void runSearch(); } }}
                              placeholder={`Autre produit du catalogue ${provider}`}
                              aria-label={`Rechercher un produit dans le catalogue ${provider}`}
                              className={FIELD}
                            />
                            <button type="button" className={BTN_GHOST} onClick={runSearch} disabled={searching || keyword.trim().length < 2}>
                              {searching ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Search size={14} aria-hidden />}
                              Chercher
                            </button>
                          </div>
                          {searchError && <p role="alert" className="text-[12px] text-error">{searchError}</p>}
                          {results && (
                            results.length === 0 ? (
                              <p className="text-[12px] text-faint">Aucun produit trouvé.</p>
                            ) : (
                              <ul className="m-0 max-h-40 list-none space-y-1 overflow-y-auto p-0">
                                {results.map((r) => (
                                  <li key={r.productId}>
                                    <button
                                      type="button"
                                      onClick={() => setChoice({ kind: "catalog", product: r })}
                                      className="w-full rounded-control px-2 py-1 text-left text-[12px] text-ink hover:bg-page"
                                    >
                                      {r.name ?? r.productId}
                                      {r.sku && <span className="ml-2 font-mono text-faint">{r.sku}</span>}
                                      {r.price != null && <span className="ml-2 tabular-nums text-faint">{fmtDa(r.price)}</span>}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )
                          )}
                        </>
                      )}
                      {type === "EXCHANGE" && (
                      <label className="mt-2 flex items-center gap-2 text-[12px] text-body">
                        Quantité
                        <input
                          type="number"
                          min={1}
                          max={20}
                          step={1}
                          value={quantity}
                          onChange={(e) => setQuantity(e.target.value)}
                          className={`${FIELD} w-20`}
                        />
                      </label>
                      )}
                    </div>
                  )}
                </fieldset>
              )}

              {recipient && !manual && (
                <fieldset>
                  <legend className="mb-1 block text-xs font-semibold text-ink">Destinataire</legend>
                  <p className="mb-2 text-[12px] text-body">
                    {recipient.address === undefined
                      ? "Nom et téléphone repris de la réclamation : vérifiez-les. L’adresse est celle du point relais."
                      : "Le transporteur ne communique pas les coordonnées du colis d’origine : vérifiez-les ou complétez-les."}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {RECIPIENT_FIELDS.filter((f) => recipient[f.key] !== undefined).map((f) => (
                      <label key={f.key} className={`text-[12px] text-body ${f.key === "address" ? "sm:col-span-2" : ""}`}>
                        {f.label}
                        <input
                          type={f.key === "phone" ? "tel" : "text"}
                          value={recipient[f.key] ?? ""}
                          maxLength={f.max}
                          autoComplete="off"
                          onChange={(e) => setRecipient({ ...recipient, [f.key]: e.target.value })}
                          className={`${FIELD} mt-1`}
                        />
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              {draft.deliveryMode && mode && !manual && (
                <fieldset>
                  <legend className="mb-2 block text-xs font-semibold text-ink">Mode de livraison</legend>
                  <div className="flex flex-wrap gap-4 text-[13px] text-ink">
                    {(["HOME", "STOP_DESK"] as const).map((m) => (
                      <label key={m} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="logistics-mode"
                          checked={mode === m}
                          onChange={() => changeMode(m)}
                          disabled={m === "STOP_DESK" && desks?.length === 0}
                        />
                        {m === "HOME" ? "À domicile" : "Stop desk (bureau)"}
                      </label>
                    ))}
                  </div>
                  {deskChoice && desks && desks.length > 0 && (
                    <div className="mt-3">
                      <label htmlFor="logistics-station" className="mb-1.5 block text-xs font-semibold text-ink">
                        Bureau {provider}
                      </label>
                      <select
                        id="logistics-station"
                        value={station}
                        onChange={(e) => setStation(e.target.value)}
                        className={FIELD}
                      >
                        <option value="" disabled>Choisissez un bureau…</option>
                        {desks.map((d) => (
                          <option key={d.code} value={d.code}>
                            {d.name}{d.commune && d.commune !== d.name ? ` (${d.commune})` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {draft.deliveryMode.note ? (
                    <p className="mt-1.5 text-[12px] text-body">{draft.deliveryMode.note}</p>
                  ) : draft.deliveryMode.detected ? (
                    <p className="mt-1.5 text-[12px] text-body">
                      Prérempli avec le mode du colis d’origine ({draft.deliveryMode.value === "HOME" ? "à domicile" : "stop desk"}).
                    </p>
                  ) : (
                    <p role="status" className="mt-1.5 flex items-start gap-2 text-[12px] font-medium text-warning">
                      <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
                      Mode non détecté, vérifiez : « À domicile » est prérempli par défaut.
                    </p>
                  )}
                </fieldset>
              )}

              {!manual && (
              <fieldset>
                <legend className="mb-2 block text-xs font-semibold text-ink">Frais de l’opération</legend>
                <div className="flex flex-wrap gap-4 text-[13px] text-ink">
                  {(["VENDOR", "CUSTOMER"] as const).map((payer) => (
                    <label key={payer} className="flex items-center gap-2">
                      <input type="radio" name="logistics-payer" checked={feePayer === payer} onChange={() => changePayer(payer)} />
                      {payer === "VENDOR" ? "À ma charge" : "À la charge du client"}
                    </label>
                  ))}
                </div>
                <p className="mt-1.5 text-[12px] text-body">
                  Frais estimés : {estimatedFees != null ? fmtDa(estimatedFees) : "estimation indisponible"}
                </p>
              </fieldset>
              )}

              <div>
                <label htmlFor="logistics-amount" className="mb-1.5 block text-xs font-semibold text-ink">
                  {manual === "REFUND_PAID" || followUp === "REFUND_PAID" ? "Montant à rendre au client" : AMOUNT_LABELS[type]}
                </label>
                {draft.amountEditable ? (
                  <input
                    id="logistics-amount"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className={`${FIELD} tabular-nums`}
                  />
                ) : (
                  <p id="logistics-amount" className="text-[13px] text-ink">0 DA</p>
                )}
                <p className="mt-1 text-[12px] text-faint">
                  {manual === "REFUND_PAID" || followUp === "REFUND_PAID" ? "Montant que vous rendez vous-même au client, pour votre suivi."
                    : manual === "PRODUCT_RECEIVED" ? "Le client vous envoie le produit : aucun montant."
                    : !draft.amountEditable && type !== "REPAIR_PICKUP" ? `${provider} n’encaisse rien pour cette opération.`
                    : amountHint(type, provider)}
                </p>
              </div>

              {submitError && (
                <p role="alert" className="flex items-start gap-2 text-[13px] font-medium text-error">
                  <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
                  {submitError}
                </p>
              )}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line px-5 py-4">
          <button type="button" className={BTN_GHOST} onClick={onClose} disabled={submitting}>Annuler</button>
          {draft && (
            <button type="button" className={BTN_PRIMARY} onClick={submit} disabled={!canSubmit}>
              {submitting && <Loader2 size={14} className="animate-spin" aria-hidden />}
              {submitting ? (manual ? "Enregistrement…" : `Création chez ${provider}…`) : "Confirmer"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
