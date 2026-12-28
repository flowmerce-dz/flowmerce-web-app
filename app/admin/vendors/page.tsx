import type { ElementType } from "react";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { formatDate, VENDOR_STATUS_LABELS, DOCUMENT_TYPE_LABELS } from "@/lib/utils";
import { VendorActions } from "@/components/admin/VendorActions";
import { DocumentReviewSection } from "@/components/admin/DocumentReviewSection";
import Link from "next/link";
import {
  Clock,
  CheckCircle2,
  XCircle,
  FileText,
  Bell,
  ClipboardList,
  AlertTriangle,
} from "lucide-react";

export default async function AdminVendorsPage() {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");

  const user = session.user;
  if (user?.role !== "ADMIN") redirect("/dashboard");

  const vendors = await prisma.vendor.findMany({
    include: {
      user:      { select: { email: true, name: true, createdVia: { select: { name: true } } } },
      documents: { orderBy: { createdAt: "desc" } },
    },
    orderBy: { createdAt: "desc" },
  });

  const statusColors: Record<string, string> = {
    PENDING:             "bg-warning/8 text-warning border-warning/25",
    APPROVED:            "bg-success/8 text-success border-success/25",
    REJECTED:            "bg-error/8 text-error border-error/25",
    DOCUMENTS_REQUESTED: "bg-warning/8 text-warning border-warning/25",
  };

  const StatusIcon: Record<string, ElementType> = {
    PENDING:             Clock,
    APPROVED:            CheckCircle2,
    REJECTED:            XCircle,
    DOCUMENTS_REQUESTED: FileText,
  };

  const counts = {
    PENDING:             vendors.filter((v) => v.status === "PENDING").length,
    APPROVED:            vendors.filter((v) => v.status === "APPROVED").length,
    REJECTED:            vendors.filter((v) => v.status === "REJECTED").length,
    DOCUMENTS_REQUESTED: vendors.filter((v) => v.status === "DOCUMENTS_REQUESTED").length,
  };

  const pendingTotal = counts.PENDING + counts.DOCUMENTS_REQUESTED;

  return (
    <>
      {/* ── En-tête ── */}
      <div className="bg-paper border-b border-rule px-4 sm:px-6 py-3 sticky top-0 z-10">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-sm font-semibold text-ink">Inscriptions vendeurs</h1>
              {pendingTotal > 0 && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-warning/8 text-warning border border-warning/25">
                  <Bell size={10} />
                  {pendingTotal} en attente
                </span>
              )}
            </div>
            <p className="text-xs text-muted mt-0.5">
              Vérifiez les demandes d&apos;inscription et les documents soumis.
            </p>
          </div>
          <p className="text-xs text-muted">
            {vendors.length} vendeur{vendors.length !== 1 ? "s" : ""} au total
          </p>
        </div>
      </div>

      {/* ── Contenu ── */}
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 space-y-3.5">

        {/* Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5">
          {[
            { label: "En attente",     value: counts.PENDING },
            { label: "Docs à fournir", value: counts.DOCUMENTS_REQUESTED },
            { label: "Approuvés",      value: counts.APPROVED },
            { label: "Rejetés",        value: counts.REJECTED },
          ].map(({ label, value }) => (
            <div key={label} className="bg-paper border border-rule rounded-lg px-3.5 py-2.5">
              <p className="text-xs text-muted leading-none">{label}</p>
              <p className="text-lg font-semibold mt-1.5 leading-none tabular-nums text-ink">{value}</p>
            </div>
          ))}
        </div>

        {/* Liste des vendeurs */}
        {vendors.length === 0 ? (
          <div className="bg-paper rounded-lg border border-dashed border-rule py-12 text-center">
            <ClipboardList size={24} className="mx-auto text-edge mb-2" />
            <p className="text-sm font-medium text-muted">Aucun vendeur inscrit</p>
            <p className="text-xs text-muted mt-1">Les nouvelles inscriptions apparaîtront ici.</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {vendors.map((vendor) => {
              const isSuspended =
                vendor.status === "REJECTED" &&
                (vendor.rejectionReason?.startsWith("[SUSPENDU]") ?? false);

              const requestedTypes = vendor.requestedDocuments as string[];
              const hasDocuments   = vendor.documents.length > 0;
              const pendingDocs    = vendor.documents.filter((d) => d.status === "PENDING").length;
              const hasDocsToReview = vendor.status === "DOCUMENTS_REQUESTED" && hasDocuments;

              const StatusIconComp = StatusIcon[isSuspended ? "REJECTED" : vendor.status];
              const statusClass    = isSuspended
                ? "bg-error/8 text-error border-error/25"
                : statusColors[vendor.status];
              const statusLabel    = isSuspended ? "Suspendu" : VENDOR_STATUS_LABELS[vendor.status];

              const infoRows = [
                { label: "Contact",     value: vendor.user.name },
                { label: "Email",       value: vendor.user.email },
                { label: "Téléphone",   value: vendor.phone },
                { label: "Adresse",     value: vendor.address ?? "—" },
                { label: "Inscrit le",  value: formatDate(vendor.createdAt) },
              ];

              return (
                <div
                  key={vendor.id}
                  className={`bg-paper rounded-lg border overflow-hidden ${
                    hasDocsToReview && pendingDocs > 0
                      ? "border-warning/25"
                      : "border-rule"
                  }`}
                >
                  {/* ── Ligne titre ── */}
                  <div className="px-4 sm:px-5 py-3 flex items-start justify-between gap-3 sm:gap-4">
                    <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                      <p className="text-sm font-semibold text-ink">
                        {vendor.companyName}
                      </p>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border ${statusClass}`}
                      >
                        <StatusIconComp size={10} />
                        {statusLabel}
                      </span>
                      {vendor.user.createdVia && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-brand-soft text-brand-ink border border-brand/25">
                          Créé via {vendor.user.createdVia.name}
                        </span>
                      )}
                      {hasDocsToReview && pendingDocs > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-warning text-paper border border-warning/60">
                          <Bell size={10} />
                          {pendingDocs} doc{pendingDocs > 1 ? "s" : ""} à
                          réviser
                        </span>
                      )}
                    </div>
                    <div className="shrink-0">
                      <VendorActions
                        vendorId={vendor.id}
                        vendorStatus={vendor.status}
                        isSuspended={isSuspended}
                        submittedDocTypes={vendor.documents.map(
                          (d) => d.type as string,
                        )}
                      />
                    </div>
                  </div>

                  {/* ── Informations ──
                      `flex-wrap` plutôt qu'une grille : cinq libellés courts
                      dans une grille à trois colonnes forçaient une deuxième
                      ligne à moitié vide. En flux, ils tiennent sur une seule
                      ligne et ne s'enroulent que si la place manque. */}
                  <div className="px-4 sm:px-5 pb-3 border-t border-rule pt-3">
                    <dl className="flex flex-wrap gap-x-7 gap-y-2.5">
                      {infoRows.map(({ label, value }) => (
                        <div key={label} className="min-w-0">
                          <dt className="text-[11px] leading-none text-muted">{label}</dt>
                          <dd className="text-xs font-medium text-ink mt-1 leading-tight break-all">
                            {value}
                          </dd>
                        </div>
                      ))}
                    </dl>

                    {/* Note rejet ou suspension */}
                    {vendor.rejectionReason && !isSuspended && (
                      <div className="mt-2.5 flex items-start gap-2 bg-error/8 border border-error/25 rounded-lg px-3 py-2">
                        <AlertTriangle
                          size={12}
                          className="text-error shrink-0 mt-0.5"
                        />
                        <p className="text-xs text-error">
                          <span className="font-semibold">
                            Motif de rejet :{" "}
                          </span>
                          {vendor.rejectionReason}
                        </p>
                      </div>
                    )}
                    {isSuspended && (
                      <div className="mt-2.5 flex items-start gap-2 bg-error/8 border border-error/25 rounded-lg px-3 py-2">
                        <AlertTriangle
                          size={12}
                          className="text-error shrink-0 mt-0.5"
                        />
                        <p className="text-xs text-error">
                          <span className="font-semibold">
                            Motif de suspension :{" "}
                          </span>
                          {vendor.rejectionReason?.replace("[SUSPENDU] ", "")}
                        </p>
                      </div>
                    )}

                    {/* Documents demandés et lien profil sur une même rangée :
                        le lien s'offrait auparavant une ligne à lui tout seul. */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {requestedTypes.map((docType) => {
                          const submitted = vendor.documents.find(
                            (d) => d.type === docType,
                          );
                          const accepted = submitted?.status === "ACCEPTED";
                          const rejected = submitted?.status === "REJECTED";
                          return (
                            <span
                              key={docType}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border ${
                                accepted
                                  ? "bg-success/8 text-success border-success/25"
                                  : rejected
                                  ? "bg-error/8 text-error border-error/25"
                                  : submitted
                                  ? "bg-warning/8 text-warning border-warning/25"
                                  : "bg-paper-2 text-muted border-rule"
                              }`}
                            >
                              {accepted ? (
                                <CheckCircle2 size={10} />
                              ) : rejected ? (
                                <XCircle size={10} />
                              ) : submitted ? (
                                <Clock size={10} />
                              ) : (
                                <div className="w-2 h-2 rounded-full border border-edge" />
                              )}
                              {DOCUMENT_TYPE_LABELS[
                                docType as keyof typeof DOCUMENT_TYPE_LABELS
                              ] ?? docType}
                            </span>
                          );
                        })}
                      </div>

                      <Link
                        href={`/admin/clients/${vendor.id}`}
                        className="ml-auto rounded text-xs font-medium text-accent hover:text-accent-hover hover:underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                      >
                        Voir le profil complet
                      </Link>
                    </div>
                  </div>

                  {/* ── Section révision documents ── */}
                  {hasDocsToReview && (
                    <div className="border-t border-warning/25 bg-warning/8 px-4 sm:px-5 py-4">
                      <DocumentReviewSection
                        vendorId={vendor.id}
                        vendorStatus={vendor.status}
                        requestedDocuments={requestedTypes}
                        documents={vendor.documents.map((d) => ({
                          id: d.id,
                          type: d.type as string,
                          name: d.name,
                          url: `/api/vendors/documents/view?id=${d.id}`,
                          status: d.status as
                            | "PENDING"
                            | "ACCEPTED"
                            | "REJECTED",
                          rejectionReason: d.rejectionReason,
                          createdAt: d.createdAt.toISOString(),
                        }))}
                        alreadySubmittedTypes={vendor.documents
                          .map((d) => d.type as string)
                          .filter((t) => !requestedTypes.includes(t))}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
