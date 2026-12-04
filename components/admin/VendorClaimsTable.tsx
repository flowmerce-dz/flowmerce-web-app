import { CLAIM_STATUS_LABELS, formatClaimType, formatDate } from "@/lib/utils";
import { VENDOR_DECISION_LABELS, type VendorDecision } from "@/lib/constants";
import { AmendDecision } from "@/components/claims/AmendDecision";
import { XCircle } from "lucide-react";

/**
 * Tableau des réclamations d'un vendeur.
 *
 * Partagé par la fiche client (les 5 dernières) et la page dédiée
 * (`/admin/clients/[vendorId]/claims`, paginée) : les deux affichaient sinon
 * les mêmes six colonnes, à deux endroits, avec deux barèmes de score.
 *
 * Une réclamation déjà tranchée ne change plus de décision côté vendeur : la
 * colonne Action permet à l'admin de la corriger, motif à l'appui (audit RS-01).
 */

export type VendorClaimRow = {
  id: string;
  customerName: string;
  customerEmail: string;
  orderId: string;
  type: string | null;
  status: string;
  aiScore: number | null;
  aiDecision: string | null;
  policyRejected: boolean;
  createdAt: Date;
};

const STATUS_BADGE: Record<string, string> = {
  PENDING:     "bg-warning/8 text-warning border border-warning/25",
  APPROVED:    "bg-success/8 text-success border border-success/25",
  REJECTED:    "bg-error/8 text-error border border-error/25",
  IN_PROGRESS: "bg-accent/8 text-accent border border-accent/25",
};

const TH =
  "text-left text-xs font-semibold text-muted px-4 sm:px-6 py-3";

export function VendorClaimsTable({ claims }: { claims: VendorClaimRow[] }) {
  if (claims.length === 0) return <VendorClaimsEmpty />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-150">
        <thead>
          <tr className="border-b border-rule bg-paper-2">
            <th className={TH}>Client</th>
            <th className={TH}>Commande</th>
            <th className={TH}>Type</th>
            <th className={TH}>Statut</th>
            <th className={TH}>Score IA</th>
            <th className={TH}>Date</th>
            <th className={TH}>Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {claims.map((claim) => (
            <tr key={claim.id} className="hover:bg-paper-2 transition-colors">
              <td className="px-4 sm:px-6 py-3.5">
                <p className="text-sm font-medium text-ink leading-tight">
                  {claim.customerName}
                </p>
                <p className="text-xs text-muted mt-0.5">{claim.customerEmail}</p>
              </td>
              <td className="px-4 sm:px-6 py-3.5">
                <span className="text-xs font-mono bg-paper-3 text-ink-2 px-2 py-1 rounded-md">
                  {claim.orderId}
                </span>
              </td>
              <td className="px-4 sm:px-6 py-3.5">
                <span className="text-xs text-ink-2">{formatClaimType(claim.type)}</span>
              </td>
              <td className="px-4 sm:px-6 py-3.5">
                <span
                  className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${
                    STATUS_BADGE[claim.status] ?? "bg-paper-3 text-ink-2"
                  }`}
                >
                  {CLAIM_STATUS_LABELS[claim.status as keyof typeof CLAIM_STATUS_LABELS] ??
                    claim.status}
                </span>
                {claim.aiDecision && (
                  <p className="text-xs text-muted mt-1">
                    {VENDOR_DECISION_LABELS[claim.aiDecision as VendorDecision] ?? claim.aiDecision}
                  </p>
                )}
              </td>
              <td className="px-4 sm:px-6 py-3.5">
                <AiScore score={claim.aiScore} />
              </td>
              <td className="px-4 sm:px-6 py-3.5">
                <p className="text-xs text-muted whitespace-nowrap">
                  {formatDate(claim.createdAt)}
                </p>
              </td>
              <td className="px-4 sm:px-6 py-3.5">
                {!claim.policyRejected && (claim.status === "APPROVED" || claim.status === "REJECTED") ? (
                  <AmendDecision claimId={claim.id} currentDecision={claim.aiDecision} />
                ) : (
                  <span className="text-xs text-muted">Aucune</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function VendorClaimsEmpty({
  hint = "Les réclamations de ce vendeur apparaîtront ici.",
}: {
  hint?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="w-10 h-10 rounded-xl bg-paper-3 flex items-center justify-center mb-3">
        <XCircle className="w-5 h-5 text-edge" />
      </div>
      <p className="text-sm font-medium text-muted">Aucune réclamation</p>
      <p className="text-xs text-muted mt-1">{hint}</p>
    </div>
  );
}

function AiScore({ score }: { score: number | null }) {
  if (score === null) return <span className="text-xs text-muted">Non noté</span>;

  const tone =
    score >= 0.7
      ? { bar: "bg-success", text: "text-success" }
      : score >= 0.4
        ? { bar: "bg-warning", text: "text-warning" }
        : { bar: "bg-error", text: "text-error" };

  return (
    <div className="flex items-center gap-2">
      <div className="w-14 bg-paper-3 rounded-full h-1.5 overflow-hidden">
        <div
          className={`h-full rounded-full ${tone.bar}`}
          style={{ width: `${score * 100}%` }}
        />
      </div>
      <span className={`text-xs font-medium tabular-nums ${tone.text}`}>
        {Math.round(score * 100)}%
      </span>
    </div>
  );
}
