"use client";

// components/claims/ClaimActions.tsx — Flowmerce
//
// Actions sur une réclamation :
//   · « Approuver » ouvre une modale où le vendeur choisit la décision
//     effective avant envoi au client ;
//   · « En cours », à côté, passe la réclamation en cours d'examen sans
//     décider — le client en est notifié (e-mail, Telegram s'il est relié).
//
// Le vendeur tranche parmi 4 décisions — les 3 classes ML + Remboursement.
// Le ML ne peut jamais recommander un remboursement (contrat 3 classes), mais
// le client peut l'avoir demandé (claim.type = REFUND) : sans cette option, sa
// demande ne pouvait jamais être validée telle quelle.
//
// Le statut découle de la décision :
//   Exchange / Repair / Refund → APPROVED
//   Reject                     → REJECTED

import { useState } from "react";
import { useRouter } from "next/navigation";
import { X, CheckCircle, AlertTriangle, Clock, XCircle } from "lucide-react";
import { VENDOR_DECISION_LABELS, type VendorDecision } from "@/lib/constants";

type Props = {
  claimId:        string;
  aiDecision?:    string | null;
  aiScore?:       number | null;
  currentStatus?: string;
  /** Résolution demandée par le client (enum Prisma ClaimType). */
  claimType?:     "EXCHANGE" | "REFUND" | "REPAIR" | null;
  /**
   * Résolutions accordables quand la catégorie du produit les restreint
   * (« Échange uniquement »). Le refus reste toujours proposé. Vide
   * (« Aucun retour ») : seul « Refuser » est proposé. Absent : les quatre
   * décisions, comme avant ; le serveur contrôle dans tous les cas.
   */
  allowed?:       readonly VendorDecision[];
};

const RESOLUTION_OPTIONS: {
  value: VendorDecision; dot: string; cls: string
}[] = [
  { value: "Exchange", dot: "bg-brand",    cls: "border-brand/25 bg-brand-soft text-brand-ink"          },
  { value: "Repair",   dot: "bg-warning-fill",   cls: "border-warning-line bg-warning-soft text-warning"       },
  { value: "Refund",   dot: "bg-success-fill", cls: "border-success-line bg-success-soft text-success" },
  { value: "Reject",   dot: "bg-error-fill",     cls: "border-error-line bg-error-soft text-error"             },
];

// Résolution demandée par le client → décision équivalente côté vendeur.
const TYPE_TO_DECISION: Record<string, VendorDecision> = {
  EXCHANGE: "Exchange",
  REFUND:   "Refund",
  REPAIR:   "Repair",
};

export function ClaimActions({ claimId, aiDecision, aiScore, currentStatus, claimType, allowed }: Props) {
  const router = useRouter();

  const requested = claimType ? TYPE_TO_DECISION[claimType] ?? null : null;

  const options = allowed
    ? RESOLUTION_OPTIONS.filter(o => o.value === "Reject" || allowed.includes(o.value))
    : RESOLUTION_OPTIONS;
  const isOffered = (d: string | null | undefined): d is VendorDecision =>
    !!d && options.some(o => o.value === d);
  // Catégorie « Aucun retour » : rien ne peut être accordé, seul le refus reste.
  const rejectOnly = !!allowed && allowed.length === 0;

  // Pré-sélection : la reco ML si elle existe, sinon la demande du client —
  // pourvu qu'elle soit encore proposée.
  const defaultResolution = (): VendorDecision | "" =>
    rejectOnly ? "Reject" : isOffered(aiDecision) ? aiDecision : isOffered(requested) ? requested : "";

  const [loading,    setLoading]    = useState(false);
  const [open,       setOpen]       = useState(false);
  const [resolution, setResolution] = useState<VendorDecision | "">(defaultResolution());
  const [note,       setNote]       = useState("");
  const [error,      setError]      = useState<string | null>(null);
  // Erreur du bouton « En cours » (hors modale).
  const [rowError,   setRowError]   = useState<string | null>(null);

  const confidence = aiScore != null ? Math.round(aiScore * 100) : null;
  const canAct     = currentStatus !== "APPROVED" && currentStatus !== "REJECTED";

  // Le ML a recommandé autre chose que ce que le client demande.
  const diverges = !!aiDecision && !!requested && aiDecision !== requested;

  const submit = async (status: "APPROVED" | "REJECTED") => {
    if (!resolution) return;
    setLoading(true);
    setError(null);

    const res = await fetch(`/api/claims/${claimId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status,
        aiDecision: resolution,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);

    setLoading(false);

    if (!res?.ok) {
      const detail = await res?.json().catch(() => null);
      setError(detail?.error ?? "L'enregistrement a échoué. Réessayez.");
      return;
    }

    setOpen(false);
    setNote("");
    router.refresh();
  };

  // Passage « en cours d'examen », sans décision ni note.
  const markInProgress = async () => {
    setLoading(true);
    setRowError(null);

    const res = await fetch(`/api/claims/${claimId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ status: "IN_PROGRESS" }),
    }).catch(() => null);

    setLoading(false);

    if (!res?.ok) {
      const detail = await res?.json().catch(() => null);
      setRowError(detail?.error ?? "L'enregistrement a échoué. Réessayez.");
      return;
    }
    router.refresh();
  };

  if (!canAct) {
    return <span className="text-xs text-faint italic">Traitée</span>;
  }

  // Un refus reste un refus : le bouton de confirmation change de libellé et de
  // couleur pour que l'action envoyée soit sans ambiguïté.
  const isReject = resolution === "Reject";

  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          {rejectOnly ? (
            <button
              onClick={() => { setResolution(defaultResolution()); setNote(""); setError(null); setOpen(true); }}
              disabled={loading}
              title="La catégorie de ce produit n'accepte aucun retour : seul le refus est possible."
              className="text-xs px-2.5 py-1.5 rounded-lg font-medium transition-colors disabled:opacity-50 bg-error hover:bg-error-hover text-on-brand flex items-center gap-1 w-fit"
            >
              <XCircle className="w-3 h-3" />
              Refuser
            </button>
          ) : (
            <button
              onClick={() => { setResolution(defaultResolution()); setNote(""); setError(null); setOpen(true); }}
              disabled={loading}
              className="text-xs px-2.5 py-1.5 rounded-lg font-medium transition-colors disabled:opacity-50 bg-success hover:bg-success-hover text-on-brand flex items-center gap-1 w-fit"
            >
              <CheckCircle className="w-3 h-3" />
              Approuver
            </button>
          )}
          {currentStatus !== "IN_PROGRESS" && !rejectOnly && (
            <button
              onClick={markInProgress}
              disabled={loading}
              title="Passer la réclamation en cours d'examen, sans décider. Le client est notifié."
              className="text-xs px-2.5 py-1.5 rounded-lg font-medium transition-colors disabled:opacity-50 border border-line bg-surface text-body hover:bg-page hover:text-ink flex items-center gap-1 w-fit whitespace-nowrap"
            >
              <Clock className="w-3 h-3" />
              En cours
            </button>
          )}
        </div>
        {rowError && <p className="text-xs text-error">{rowError}</p>}
      </div>

      {/* `overflow-y-auto` + `items-start` : centrée sans défilement propre, la
          modale devenait inatteignable dès que son contenu dépassait la hauteur
          de l'écran, et la page paraissait figée. `my-auto` la recentre quand
          elle tient, sans bloquer le défilement sinon. */}
      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-ink/40 p-4">
          <div className="my-auto w-full max-w-md rounded-xl border border-line bg-surface shadow-lg">

            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-line">
              <div>
                <h3 className="text-sm font-semibold text-ink">Traiter la réclamation</h3>
                <p className="text-xs text-body mt-0.5">
                  Choisissez la décision à appliquer et à notifier au client.
                </p>
              </div>
              <button onClick={() => setOpen(false)} className="text-faint hover:text-body transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-4">

              {/* Demande client vs recommandation ML */}
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-page border border-line rounded-lg px-3 py-2.5">
                  <p className="text-xs text-body font-medium">Demande client</p>
                  <p className="text-sm font-semibold text-ink mt-0.5">
                    {requested ? VENDOR_DECISION_LABELS[requested] : "Aucune"}
                  </p>
                </div>
                <div className="bg-brand-soft border border-brand/25 rounded-lg px-3 py-2.5">
                  <p className="text-xs text-brand font-medium">Reco. IA</p>
                  <p className="text-sm font-semibold text-brand-ink mt-0.5">
                    {aiDecision
                      ? VENDOR_DECISION_LABELS[aiDecision as VendorDecision] ?? aiDecision
                      : "Non analysée"}
                    {confidence !== null && (
                      <span className="ml-1.5 text-xs font-normal text-brand">{confidence}%</span>
                    )}
                  </p>
                </div>
              </div>

              {diverges && (
                <div className="flex items-start gap-2 text-xs text-warning bg-warning-soft border border-warning-line rounded-lg px-3 py-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    L&apos;IA ne recommande pas ce que le client demande. Votre choix ci-dessous
                    fait foi et sera enregistré comme décision manuelle.
                  </span>
                </div>
              )}

              {/* Sélecteur de décision */}
              <div>
                <label className="block text-xs font-semibold text-ink mb-2">
                  Décision à appliquer <span className="text-error font-normal normal-case">*</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {options.map(opt => (
                    <label
                      key={opt.value}
                      className={`flex items-center gap-2 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                        resolution === opt.value
                          ? opt.cls + " border-current"
                          : "border-line hover:border-edge bg-page text-body"
                      }`}
                    >
                      <input
                        type="radio"
                        name="resolution"
                        value={opt.value}
                        checked={resolution === opt.value}
                        onChange={() => setResolution(opt.value)}
                        className="sr-only"
                      />
                      <span className="text-xs font-medium">{VENDOR_DECISION_LABELS[opt.value]}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Note */}
              <div>
                <label className="block text-xs font-semibold text-ink mb-2">
                  Note <span className="font-normal text-faint">(optionnel)</span>
                </label>
                <textarea
                  rows={2}
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  placeholder="Commentaire visible dans la notification client…"
                  className="w-full border border-line rounded-lg px-3 py-2 text-sm text-ink placeholder-faint focus:outline-none focus:ring-2 focus:ring-brand focus:border-transparent resize-none transition"
                />
              </div>

              {error && (
                <p className="text-xs text-error bg-error-soft border border-error-line rounded-lg px-3 py-2">
                  {error}
                </p>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 pb-5 space-y-2">
              <div className="flex gap-2">
                <button
                  onClick={() => setOpen(false)}
                  className="flex-1 border border-line text-body py-2 rounded-lg text-sm font-medium hover:bg-page active:bg-line transition-colors"
                >
                  Annuler
                </button>
                <button
                  onClick={() => submit(isReject ? "REJECTED" : "APPROVED")}
                  disabled={loading || !resolution}
                  className={`flex-1 py-2 rounded-lg text-sm font-medium text-on-brand transition-colors disabled:opacity-50 ${
                    isReject ? "bg-error hover:bg-error-hover" : "bg-success hover:bg-success-hover"
                  }`}
                >
                  {loading
                    ? "Envoi…"
                    : isReject
                      ? "Refuser & notifier le client"
                      : "Valider & notifier le client"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
