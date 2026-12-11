"use client";

// components/claims/ZrLogistics.tsx — Flowmerce
//
// Section « Logistique ZR » du détail d'une réclamation : boutons d'action,
// fenêtre de confirmation (avant tout appel de création chez ZR), puis
// opérations créées — n° de suivi, statut logistique, historique des états.
//
// Le serveur revérifie tout (lib/delivery/operations.ts) : cette interface ne
// fait que proposer. Le bouton de confirmation est verrouillé pendant l'envoi,
// et le serveur garantit de toute façon une seule création par type.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, Search, Truck, X } from "lucide-react";
import type { DeliveryOperationType } from "@prisma/client";
import { BTN_GHOST, BTN_PRIMARY, Card, CardTitle, FIELD } from "@/components/dashboard/ui";
import type { ClaimLogistics } from "@/lib/delivery/logistic-status";
import type { ClaimLogisticsView, OperationView } from "@/lib/delivery/logistics-view";
import type { OperationDraft, OperationRecipient } from "@/lib/delivery/operations";
import type { CatalogProduct } from "@/lib/delivery/types";
import {
  createLogisticsAction,
  prepareLogisticsAction,
  searchZrCatalogAction,
} from "@/app/dashboard/claims/[claimId]/logistics-actions";

const ACTION_LABELS: Record<DeliveryOperationType, string> = {
  EXCHANGE:      "Créer l’échange",
  REFUND:        "Créer le remboursement",
  REPAIR_PICKUP: "Récupérer le produit",
  REPAIR_RESEND: "Renvoyer au client",
};

const AMOUNT_LABELS: Record<DeliveryOperationType, string> = {
  EXCHANGE:      "Montant encaissé auprès du client à la livraison",
  REFUND:        "Montant rendu au client par le livreur",
  REPAIR_PICKUP: "Montant",
  REPAIR_RESEND: "Montant encaissé auprès du client à la livraison",
};

const AMOUNT_HINTS: Record<DeliveryOperationType, string> = {
  EXCHANGE:      "Ajoutez une éventuelle différence de prix.",
  REFUND:        "Déduit de votre solde ZR. Si le client paie les frais, vous pouvez les retrancher.",
  REPAIR_PICKUP: "Récupération seule : aucun montant.",
  REPAIR_RESEND: "Par exemple, les frais de renvoi si le client les paie.",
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

export function ZrLogistics({ claimId, view }: { claimId: string; view: ClaimLogisticsView }) {
  const [dialog, setDialog] = useState<DeliveryOperationType | null>(null);

  return (
    <Card>
      <CardTitle>
        <Truck size={14} className="mr-2 inline-block -translate-y-px text-faint" aria-hidden />
        Logistique ZR
        {view.status && <span className="ml-2 align-middle"><LogisticsBadge status={view.status} /></span>}
      </CardTitle>

      {view.actions.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {view.actions.map((type) => (
            <button key={type} type="button" className={BTN_PRIMARY} onClick={() => setDialog(type)}>
              {ACTION_LABELS[type]}
            </button>
          ))}
        </div>
      )}

      {view.operations.length === 0 ? (
        <p className="text-[13px] text-body">
          Aucune opération créée chez ZR Express pour cette réclamation.
        </p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {view.operations.map((op) => <OperationItem key={op.id} op={op} />)}
        </ul>
      )}

      {dialog && (
        <ConfirmDialog
          claimId={claimId}
          type={dialog}
          catalogSearch={view.catalogSearch}
          onClose={() => setDialog(null)}
        />
      )}
    </Card>
  );
}

function OperationItem({ op }: { op: OperationView }) {
  const status =
    op.requestStatus === "PENDING" ? { label: op.stalePending ? "Création non confirmée" : "Création en cours", cls: TONE.neutral }
    : op.requestStatus === "FAILED" ? { label: "Création échouée", cls: TONE.danger }
    : LOGISTIC_LABEL[op.logisticStatus ?? "CREATED"];
  const stepDone = op.type === "REPAIR_PICKUP" && op.logisticStatus === "COMPLETED";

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
      {op.stalePending && (
        <p className="mt-2 text-[12px] text-warning">
          La création n’a pas été confirmée. Vérifiez dans votre espace ZR avant de réessayer.
        </p>
      )}

      <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12px]">
        <dt className="text-body">{op.type === "REFUND" ? "Rendu au client" : "Encaissé"}</dt>
        <dd className="m-0 tabular-nums text-ink">{fmtDa(op.amount)}</dd>
        <dt className="text-body">Frais</dt>
        <dd className="m-0 text-ink">
          {op.feePayer === "VENDOR" ? "À votre charge" : "À la charge du client"}
          {op.deliveryPrice != null && ` · livraison ${fmtDa(op.deliveryPrice)}`}
          {op.returnPrice != null && ` · retour ${fmtDa(op.returnPrice)}`}
        </dd>
        <dt className="text-body">Créée le</dt>
        <dd className="m-0 text-ink">{fmtDateTime(op.createdAt)}</dd>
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
                  {p.unknownState && <span className="ml-1 font-normal text-faint">(état ZR)</span>}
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
      {op.requestStatus === "CREATED" && op.parcels.length === 0 && (
        <p className="mt-2 text-[12px] text-faint">ZR n’a pas renvoyé de n° de colis : suivi automatique impossible.</p>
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
  onClose,
}: {
  claimId: string;
  type: DeliveryOperationType;
  /** Le transporteur propose un catalogue : recherche d'un autre produit. */
  catalogSearch: boolean;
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
  const [choice, setChoice] = useState<ProductChoice | null>(null);
  const [keyword, setKeyword] = useState("");
  const [results, setResults] = useState<CatalogProduct[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const started = useRef(false);
  const inFlight = useRef(false);

  // Chargement unique à l'ouverture (le colis est relu chez ZR).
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
      })
      .catch(() => setLoadError("Une erreur est survenue. Réessayez."))
      .finally(() => setLoading(false));
  }, [claimId, type]);

  const changePayer = (payer: "VENDOR" | "CUSTOMER") => {
    setFeePayer(payer);
    if (draft) setAmount(String(draft.amounts[payer]));
  };

  const runSearch = async () => {
    setSearching(true);
    setSearchError(null);
    const res = await searchZrCatalogAction(claimId, keyword).catch(() => null);
    setSearching(false);
    if (!res) return setSearchError("Une erreur est survenue. Réessayez.");
    if (!res.ok) return setSearchError(res.error);
    setResults(res.products);
  };

  const amountValue = Number(amount.replace(",", "."));
  const quantityValue = Number(quantity);
  const productOk = type !== "EXCHANGE" || choice !== null;
  const recipientOk = !recipient || Object.values(recipient).every((v) => v.trim() !== "");
  const canSubmit =
    !!draft && !submitting && productOk && recipientOk && Number.isFinite(amountValue) && amountValue >= 0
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
      recipient,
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
        aria-labelledby="zr-op-title"
        className="my-auto w-full max-w-lg rounded-xl border border-line bg-surface shadow-lg"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div>
            <h3 id="zr-op-title" className="text-sm font-semibold text-ink">{ACTION_LABELS[type]}</h3>
            <p className="mt-0.5 text-xs text-body">Rien n’est créé chez ZR avant votre confirmation.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" disabled={submitting} className="text-faint transition-colors hover:text-body">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {loading && (
            <p role="status" className="flex items-center gap-2 text-[13px] text-body">
              <Loader2 size={14} className="animate-spin" aria-hidden />
              Lecture du colis chez ZR…
            </p>
          )}
          {loadError && (
            <p role="alert" className="flex items-start gap-2 text-[13px] font-medium text-error">
              <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
              {loadError}
            </p>
          )}

          {draft && (
            <>
              {(type === "EXCHANGE" || type === "REPAIR_RESEND") && (
                <fieldset>
                  <legend className="mb-2 block text-xs font-semibold text-ink">
                    {type === "EXCHANGE" ? "Produit à envoyer" : "Produit renvoyé"}
                  </legend>
                  {type === "REPAIR_RESEND" ? (
                    <p className="text-[13px] text-ink">
                      {draft.products.find((p) => p.productId === draft.preselectedProductId)?.name ?? "Produit réclamé"}
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {draft.products.map((p) => (
                        <label key={p.productId} className="flex items-center gap-2 text-[13px] text-ink">
                          <input
                            type="radio"
                            name="zr-product"
                            checked={choice?.kind === "original" && choice.productId === p.productId}
                            onChange={() => setChoice({ kind: "original", productId: p.productId })}
                          />
                          {p.name ?? p.productId}
                          {p.sku && <span className="font-mono text-[11px] text-faint">{p.sku}</span>}
                          {p.productId === draft.preselectedProductId && <span className="text-[11px] text-faint">(réclamé)</span>}
                        </label>
                      ))}
                      {choice?.kind === "catalog" && (
                        <p className="text-[13px] font-semibold text-ink">
                          Catalogue : {choice.product.name ?? choice.product.productId}
                        </p>
                      )}
                      {catalogSearch && (
                        <>
                          <div className="mt-2 flex gap-2">
                            <input
                              type="search"
                              value={keyword}
                              onChange={(e) => setKeyword(e.target.value)}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void runSearch(); } }}
                              placeholder="Autre produit du catalogue ZR"
                              aria-label="Rechercher un produit dans le catalogue ZR"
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
                    </div>
                  )}
                </fieldset>
              )}

              {recipient && (
                <fieldset>
                  <legend className="mb-1 block text-xs font-semibold text-ink">Destinataire</legend>
                  <p className="mb-2 text-[12px] text-body">
                    Le transporteur ne communique pas les coordonnées du colis d’origine : vérifiez-les ou complétez-les.
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {RECIPIENT_FIELDS.map((f) => (
                      <label key={f.key} className={`text-[12px] text-body ${f.key === "address" ? "sm:col-span-2" : ""}`}>
                        {f.label}
                        <input
                          type={f.key === "phone" ? "tel" : "text"}
                          value={recipient[f.key]}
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

              <fieldset>
                <legend className="mb-2 block text-xs font-semibold text-ink">Frais de l’opération</legend>
                <div className="flex flex-wrap gap-4 text-[13px] text-ink">
                  {(["VENDOR", "CUSTOMER"] as const).map((payer) => (
                    <label key={payer} className="flex items-center gap-2">
                      <input type="radio" name="zr-payer" checked={feePayer === payer} onChange={() => changePayer(payer)} />
                      {payer === "VENDOR" ? "À ma charge" : "À la charge du client"}
                    </label>
                  ))}
                </div>
                <p className="mt-1.5 text-[12px] text-body">
                  Frais estimés : {draft.estimatedFees != null ? fmtDa(draft.estimatedFees) : "estimation indisponible"}
                </p>
              </fieldset>

              <div>
                <label htmlFor="zr-amount" className="mb-1.5 block text-xs font-semibold text-ink">
                  {AMOUNT_LABELS[type]}
                </label>
                {draft.amountEditable ? (
                  <input
                    id="zr-amount"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className={`${FIELD} tabular-nums`}
                  />
                ) : (
                  <p id="zr-amount" className="text-[13px] text-ink">0 DA</p>
                )}
                <p className="mt-1 text-[12px] text-faint">{AMOUNT_HINTS[type]}</p>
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
              {submitting ? "Création chez ZR…" : "Confirmer"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
