import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import Link from "next/link";
import {
  formatDate,
  CLAIM_TYPE_LABELS,
  DOCUMENT_TYPE_LABELS,
} from "@/lib/utils";
import {
  CheckCircle2, XCircle, Clock, Circle,
  ArrowLeft, ArrowRight, Mail, Phone, MapPin, Globe,
  Key, Shield, CalendarDays, AlertTriangle,
} from "lucide-react";
import { VendorDetailActions } from "@/components/admin/VendorDetailActions";
import { DocumentReviewSection } from "@/components/admin/DocumentReviewSection";
import { VendorClaimsTable } from "@/components/admin/VendorClaimsTable";
import { fraudLevelFor, thresholdToLevel, type FraudLevel } from "@/lib/fraud-levels";

/** Nombre de réclamations affichées sur la fiche ; le reste vit sur `/claims`. */
const RECENT_CLAIMS = 5;

/** Couleur du badge « Seuil anti-fraude » : rouge = alerte le plus. */
const FRAUD_LEVEL_TONE: Record<FraudLevel, { color: string; bg: string; border: string }> = {
  STRICT:   { color: "text-error",   bg: "bg-error/8",   border: "border-error/25" },
  BALANCED: { color: "text-warning", bg: "bg-warning/8", border: "border-warning/25" },
  FLEXIBLE: { color: "text-success", bg: "bg-success/8", border: "border-success/25" },
};

export default async function AdminVendorDetailPage({
  params,
}: {
  params: Promise<{ vendorId: string }>;
}) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");

  const user = session.user;
  if (user?.role !== "ADMIN") redirect("/dashboard");

  const { vendorId } = await params;

  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    include: {
      user: { select: { email: true, name: true, createdAt: true } },
      returnPolicy: true,
      apiKeys: true,
      documents: { orderBy: { createdAt: "desc" } },
      claims: { orderBy: { createdAt: "desc" }, take: RECENT_CLAIMS },
    },
  });

  if (!vendor) redirect("/admin/clients");

  // Les compteurs se calculaient sur les réclamations chargées : le « Total »
  // plafonnait donc au `take` de la requête. On les demande à la base.
  const statusCounts = await prisma.claim.groupBy({
    by: ["status"],
    where: { vendorId },
    _count: { _all: true },
  });

  const countFor = (status: string) =>
    statusCounts.find((s) => s.status === status)?._count._all ?? 0;

  const claimStats = {
    total:    statusCounts.reduce((sum, s) => sum + s._count._all, 0),
    pending:  countFor("PENDING"),
    approved: countFor("APPROVED"),
    rejected: countFor("REJECTED"),
  };

  const isSuspended =
    vendor.status === "REJECTED" &&
    (vendor.rejectionReason?.startsWith("[SUSPENDU]") ?? false);

  const suspendReason = isSuspended
    ? vendor.rejectionReason?.replace("[SUSPENDU] ", "")
    : null;

  const activeKeys = vendor.apiKeys.filter((k) => k.isActive);

  const policy = vendor.returnPolicy;

  const acceptedTypesLabels =
    policy?.acceptedTypes?.map((t) => CLAIM_TYPE_LABELS[t] ?? t).join(", ") ?? "Non configuré";

  // Niveau et libellé : même conversion que la page marchand (lib/fraud-levels).
  const fraudLevel = policy
    ? {
        label: fraudLevelFor(policy.fraudScoreThreshold).label,
        ...FRAUD_LEVEL_TONE[thresholdToLevel(policy.fraudScoreThreshold)],
      }
    : null;

  const requestedTypes        = vendor.requestedDocuments as string[];
  const alreadySubmittedTypes = vendor.documents
    .map((d) => d.type as string)
    .filter((t) => !requestedTypes.includes(t));
  const notYetSubmittedTypes  = requestedTypes.filter(
    (t) => !vendor.documents.find((d) => d.type === t)
  );

  const statusConfig: Record<string, { label: string; cls: string; dot: string }> = {
    PENDING:             { label: "En attente",    cls: "bg-warning/8 text-warning border-warning/25",  dot: "bg-warning"  },
    APPROVED:            { label: "Active",        cls: "bg-success/8 text-success border-success/25",    dot: "bg-success"   },
    REJECTED:            { label: isSuspended ? "Suspendue" : "Refusée", cls: "bg-error/8 text-error border-error/25", dot: "bg-error" },
    DOCUMENTS_REQUESTED: { label: "Docs demandés", cls: "bg-accent/8 text-accent border-accent/25", dot: "bg-accent"  },
  };
  const badge = statusConfig[vendor.status] ?? { label: vendor.status, cls: "bg-paper-3 text-ink-2 border-rule", dot: "bg-edge" };

  // Initiales pour l'avatar
  const initials = vendor.companyName
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  return (
    <div className="min-h-screen bg-paper-2">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 sm:py-8 space-y-4 sm:space-y-6">
        {/* ── Breadcrumb ── */}
        <Link
          href="/admin/clients"
          className="inline-flex items-center gap-1.5 rounded text-sm text-muted hover:text-ink-2 transition-colors group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <ArrowLeft aria-hidden className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform motion-reduce:transition-none" />
          Retour aux boutiques
        </Link>

        {/* ── Header ── */}
        <div className="bg-paper rounded-2xl border border-rule shadow-sm px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3 sm:gap-4 min-w-0">
              {/* Avatar initiales */}
              <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-accent/15 border border-accent/25 flex items-center justify-center shrink-0">
                <span className="text-xs sm:text-sm font-bold text-accent">
                  {initials}
                </span>
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h1 className="text-lg sm:text-xl font-bold text-ink truncate">
                    {vendor.companyName}
                  </h1>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border shrink-0 ${badge.cls}`}
                  >
                    {badge.label}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 sm:gap-4 mt-1.5 text-xs text-muted">
                  <span className="flex items-center gap-1 truncate">
                    <Mail className="w-3 h-3 shrink-0" />
                    <span className="truncate">{vendor.user.email}</span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    <CalendarDays className="w-3 h-3" />
                    Inscrit le {formatDate(vendor.createdAt)}
                  </span>
                </div>
              </div>
            </div>

            <VendorDetailActions
              vendorId={vendor.id}
              isSuspended={isSuspended}
              vendorStatus={vendor.status}
              notYetSubmittedTypes={notYetSubmittedTypes}
            />
          </div>
        </div>

        {/* ── Bannière suspension ── */}
        {isSuspended && suspendReason && (
          <div className="flex items-start gap-3 bg-error/8 border border-error/25 rounded-xl px-5 py-4">
            <AlertTriangle className="w-4 h-4 text-error shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-error mb-0.5">
                Motif de la suspension
              </p>
              <p className="text-sm text-error">{suspendReason}</p>
            </div>
          </div>
        )}

        {/* ── Bannière docs demandés ── */}
        {vendor.status === "DOCUMENTS_REQUESTED" && (
          <div className="bg-accent/8 border border-accent/25 rounded-xl px-5 py-4">
            <p className="text-sm font-semibold text-accent-hover mb-3 flex items-center gap-2">
              <Shield className="w-4 h-4" />
              Documents demandés au vendeur
            </p>
            <div className="flex flex-wrap gap-2">
              {requestedTypes.length > 0 ? (
                requestedTypes.map((docType) => {
                  const submitted = vendor.documents.find(
                    (d) => d.type === docType,
                  );
                  const accepted = submitted?.status === "ACCEPTED";
                  const rejected = submitted?.status === "REJECTED";
                  return (
                    <span
                      key={docType}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border ${
                        accepted
                          ? "bg-success/8 text-success border-success/25"
                          : rejected
                          ? "bg-error/8 text-error border-error/25"
                          : submitted
                          ? "bg-warning/8 text-warning border-warning/25"
                          : "bg-paper text-accent border-accent/25"
                      }`}
                    >
                      {accepted ? (
                        <CheckCircle2 size={10} />
                      ) : rejected ? (
                        <XCircle size={10} />
                      ) : submitted ? (
                        <Clock size={10} />
                      ) : (
                        <Circle size={10} />
                      )}
                      {DOCUMENT_TYPE_LABELS[
                        docType as keyof typeof DOCUMENT_TYPE_LABELS
                      ] ?? docType}
                    </span>
                  );
                })
              ) : (
                <p className="text-sm text-accent">
                  {vendor.rejectionReason ?? "Aucun type précisé."}
                </p>
              )}
            </div>
          </div>
        )}

        {/* ── Infos boutique + Politique ── */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Infos boutique */}
          <div className="lg:col-span-2 bg-paper rounded-2xl border border-rule shadow-sm p-6">
            <h2 className="text-sm font-semibold text-ink mb-5">
              Informations de la boutique
            </h2>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex items-start gap-3">
                <div className="w-7 h-7 rounded-lg bg-paper-3 flex items-center justify-center shrink-0 mt-0.5">
                  <Mail className="w-3.5 h-3.5 text-muted" />
                </div>
                <div>
                  <dt className="text-xs text-muted mb-0.5">Email</dt>
                  <dd className="text-sm font-medium text-ink">
                    {vendor.user.email}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <div className="w-7 h-7 rounded-lg bg-paper-3 flex items-center justify-center shrink-0 mt-0.5">
                  <Phone className="w-3.5 h-3.5 text-muted" />
                </div>
                <div>
                  <dt className="text-xs text-muted mb-0.5">Téléphone</dt>
                  <dd className="text-sm font-medium text-ink">
                    {vendor.phone}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3 sm:col-span-2">
                <div className="w-7 h-7 rounded-lg bg-paper-3 flex items-center justify-center shrink-0 mt-0.5">
                  <MapPin className="w-3.5 h-3.5 text-muted" />
                </div>
                <div>
                  <dt className="text-xs text-muted mb-0.5">Adresse</dt>
                  <dd className="text-sm font-medium text-ink">
                    {vendor.address ?? "—"}
                  </dd>
                </div>
              </div>
              {vendor.website && (
                <div className="flex items-start gap-3 sm:col-span-2">
                  <div className="w-7 h-7 rounded-lg bg-accent/8 flex items-center justify-center shrink-0 mt-0.5">
                    <Globe className="w-3.5 h-3.5 text-accent" />
                  </div>
                  <div>
                    <dt className="text-xs text-muted mb-0.5">Site web</dt>
                    <dd className="text-sm font-medium text-accent">
                      {vendor.website}
                    </dd>
                  </div>
                </div>
              )}
            </dl>
          </div>

          {/* Politique de retours */}
          <div className="bg-paper rounded-2xl border border-rule shadow-sm p-6">
            <h2 className="text-sm font-semibold text-ink mb-5">
              Politique de retours
            </h2>
            {policy ? (
              <dl className="space-y-4">
                <div>
                  <dt className="text-xs text-muted mb-1">Délai maximum</dt>
                  <dd className="text-sm font-semibold text-ink">
                    {policy.maxClaimDays} jours
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted mb-1">Types acceptés</dt>
                  <dd className="text-sm font-medium text-ink">
                    {acceptedTypesLabels}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted mb-1">Validation</dt>
                  <dd>
                    {policy.validationMode === "AI_AUTO" ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-accent/8 text-accent border border-accent/25">
                        Automatique IA
                      </span>
                    ) : (
                      <span className="text-sm font-medium text-ink">
                        Manuelle
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted mb-1">
                    Refus à la livraison
                  </dt>
                  <dd>
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border ${
                        policy.allowRefusalOnDelivery
                          ? "bg-success/8 text-success border-success/25"
                          : "bg-paper-2 text-ink-2 border-rule"
                      }`}
                    >
                      {policy.allowRefusalOnDelivery ? (
                        <CheckCircle2 size={10} />
                      ) : (
                        <XCircle size={10} />
                      )}
                      {policy.allowRefusalOnDelivery
                        ? "Autorisé"
                        : "Non autorisé"}
                    </span>
                  </dd>
                </div>
                {fraudLevel && (
                  <div>
                    <dt className="text-xs text-muted mb-1">
                      Seuil anti-fraude
                    </dt>
                    <dd>
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium border ${fraudLevel.bg} ${fraudLevel.color} ${fraudLevel.border}`}
                      >
                        {policy.fraudScoreThreshold}/100, {fraudLevel.label}
                      </span>
                    </dd>
                  </div>
                )}
              </dl>
            ) : (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <Shield className="w-8 h-8 text-edge mb-2" />
                <p className="text-xs text-muted">
                  Politique non configurée
                </p>
              </div>
            )}
          </div>
        </div>

        {/* ── Révision documents ── */}
        <div className="bg-paper rounded-2xl border border-rule shadow-sm p-6">
          <DocumentReviewSection
            vendorId={vendor.id}
            vendorStatus={vendor.status}
            requestedDocuments={requestedTypes}
            documents={vendor.documents.map((d) => ({
              id: d.id,
              type: d.type as string,
              name: d.name,
              url: `/api/vendors/documents/view?id=${d.id}`,
              status: d.status as "PENDING" | "ACCEPTED" | "REJECTED",
              rejectionReason: d.rejectionReason,
              createdAt: d.createdAt.toISOString(),
            }))}
            alreadySubmittedTypes={alreadySubmittedTypes}
          />
        </div>

        {/* ── Stats réclamations ── */}
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
          {[
            { label: "Total", value: claimStats.total },
            { label: "En attente", value: claimStats.pending },
            { label: "Approuvées", value: claimStats.approved },
            { label: "Rejetées", value: claimStats.rejected },
          ].map(({ label, value }) => (
            <div key={label} className="bg-paper rounded-2xl border border-rule p-4 sm:p-5">
              <dt className="text-xs text-muted mb-1.5">{label}</dt>
              <dd className="m-0 text-2xl sm:text-3xl font-semibold text-ink tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        {/* ── Réclamations récentes ── */}
        <div className="bg-paper rounded-2xl border border-rule shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-rule flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-sm font-semibold text-ink">
                Réclamations récentes
              </h2>
              <span className="text-xs text-muted bg-paper-3 px-2 py-0.5 rounded-full">
                {RECENT_CLAIMS} dernières
              </span>
            </div>
            {claimStats.total > 0 && (
              <Link
                href={`/admin/clients/${vendor.id}/claims`}
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:text-accent-hover transition-colors group"
              >
                Voir les {claimStats.total} réclamations
                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
              </Link>
            )}
          </div>

          <VendorClaimsTable claims={vendor.claims} />
        </div>

        {/* ── Clés API ── */}
        <div className="bg-paper rounded-2xl border border-rule shadow-sm p-6">
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-sm font-semibold text-ink flex items-center gap-2">
              <Key className="w-4 h-4 text-muted" />
              Clés API
            </h2>
            <div className="flex items-center gap-2 text-xs text-muted">
              <span className="px-2 py-0.5 rounded-full bg-success/8 text-success border border-success/25 font-medium">
                {activeKeys.length} active{activeKeys.length !== 1 ? "s" : ""}
              </span>
              <span className="text-edge">/</span>
              <span>{vendor.apiKeys.length} total</span>
            </div>
          </div>

          {vendor.apiKeys.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center border border-dashed border-rule rounded-xl">
              <Key className="w-7 h-7 text-edge mb-2" />
              <p className="text-sm font-medium text-muted">
                Aucune clé API créée
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {vendor.apiKeys.map((key) => (
                <div
                  key={key.id}
                  className={`flex items-center justify-between gap-4 px-4 py-3 rounded-xl border transition-opacity ${
                    key.isActive
                      ? "border-rule bg-paper-2"
                      : "border-rule bg-paper-2 opacity-50"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        key.isActive ? "bg-success" : "bg-edge"
                      }`}
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink truncate">
                        {key.name}
                      </p>
                      <p className="text-xs text-muted font-mono mt-0.5">
                        {key.keyPrefix
                          ? `${key.keyPrefix}••••••••`
                          : "••••••••••••"}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${
                        key.isActive
                          ? "bg-success/8 text-success border border-success/25"
                          : "bg-paper-3 text-muted border border-rule"
                      }`}
                    >
                      {key.isActive ? "Active" : "Révoquée"}
                    </span>
                    {key.lastUsedAt && (
                      <p className="text-xs text-muted mt-1">
                        Utilisée le {formatDate(key.lastUsedAt)}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
