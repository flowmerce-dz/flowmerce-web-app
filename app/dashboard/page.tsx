import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { domainLabels } from "@/i18n/domain";
import { formatDate } from "@/i18n/format";
import { DocumentUploadSection } from "@/components/vendor/DocumentUploadSection";
import {
  BTN_PRIMARY,
  Card,
  CardTitle,
  EmptyState,
  FOCUS,
  NavCard,
  Notice,
  PageHeader,
  RiskBadge,
  StatTile,
  StatusBadge,
} from "@/components/dashboard/ui";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  FileText,
  Inbox,
  Key,
  Shield,
  ShieldAlert,
  XCircle,
} from "lucide-react";

export default async function DashboardPage() {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");

  const user = session.user;
  const t = await getTranslations("dashboard");
  const d = domainLabels(await getTranslations("domain"));
  const locale = (await getLocale()) as Locale;

  const vendor = await prisma.vendor.findUnique({
    where: { userId: user.id },
    include: {
      returnPolicy: true,
      apiKeys: { where: { isActive: true } },
      claims: { orderBy: { createdAt: "desc" } },
      documents: true,
    },
  });

  // ── Administrateur sans profil vendeur ──
  if (!vendor && user?.role === "ADMIN") {
    return (
      <div className="w-full max-w-5xl p-5 sm:p-10">
        <PageHeader title={user.name} subtitle={t("adminAccount")} />

        <div className="space-y-4">
          <Notice
            icon={Shield}
            title={t("noVendorProfile")}
            action={
              <Link href="/dashboard/setup-vendor" className={BTN_PRIMARY}>
                {t("createVendorProfile")}
              </Link>
            }
          >
            {t("adminProfileHint")}
          </Notice>

          <Card>
            <CardTitle>{t("administration")}</CardTitle>
            <div className="grid gap-3 sm:grid-cols-2">
              <NavCard
                href="/admin/vendors"
                icon={Shield}
                title={t("adminVendors")}
                hint={t("adminVendorsHint")}
              />
              <NavCard
                href="/admin/clients"
                icon={Inbox}
                title={t("adminClients")}
                hint={t("adminClientsHint")}
              />
            </div>
          </Card>
        </div>
      </div>
    );
  }

  if (!vendor) redirect("/auth/register");

  // ── Métriques ──
  const allClaims = vendor.claims;
  const totalClaims = allClaims.length;
  const pendingClaims = allClaims.filter((c) => c.status === "PENDING").length;
  const approvedClaims = allClaims.filter((c) => c.status === "APPROVED").length;
  const rejectedClaims = allClaims.filter((c) => c.status === "REJECTED").length;
  const inProgressClaims = allClaims.filter((c) => c.status === "IN_PROGRESS").length;
  const aiDecisions = allClaims.filter((c) => c.aiDecision !== null).length;
  const approvalRate =
    totalClaims > 0 ? Math.round((approvedClaims / totalClaims) * 100) : null;
  const recentClaims = allClaims.slice(0, 5);

  // Le seuil affiché est celui que le marchand a réellement configuré, et non
  // une constante codée en dur : le tableau de bord comptait « risque élevé »
  // au-dessus de 60, une valeur qui ne correspondait à aucun réglage produit.
  const alertThreshold = vendor.returnPolicy?.fraudScoreThreshold ?? 70;
  const overThreshold = allClaims.filter((c) => (c.fraudScore ?? 0) > alertThreshold).length;

  // ── Statut du compte ──
  const isSuspended =
    vendor.status === "REJECTED" &&
    (vendor.rejectionReason?.startsWith("[SUSPENDU]") ?? false);
  const suspendReason = isSuspended
    ? vendor.rejectionReason?.replace("[SUSPENDU] ", "")
    : null;
  const isBlocked =
    isSuspended || vendor.status === "PENDING" || vendor.status === "DOCUMENTS_REQUESTED";

  const segments = [
    { label: t("segments.pending"), count: pendingClaims, color: "bg-warning-fill" },
    { label: t("segments.approved"), count: approvedClaims, color: "bg-success-fill" },
    { label: t("segments.rejected"), count: rejectedClaims, color: "bg-error-fill" },
    { label: t("segments.inProgress"), count: inProgressClaims, color: "bg-brand" },
  ].map((s) => ({ ...s, pct: totalClaims > 0 ? (s.count / totalClaims) * 100 : 0 }));

  return (
    <div className="w-full max-w-5xl p-5 sm:p-10">
      <PageHeader
        title={vendor.companyName}
        subtitle={t("accountStatus", { name: user.name ?? "", status: d.vendorStatus(vendor.status).toLowerCase() })}
      />

      {/* ── Bandeaux d’état du compte ── */}
      {isBlocked && (
        <div className="mb-6">
          {isSuspended && (
            <Notice tone="danger" icon={XCircle} title={t("suspended")}>
              {suspendReason && (
                <p>
                  <strong>{t("reasonLabel")}</strong> {suspendReason}
                </p>
              )}
              <p className="mt-1">{t("contactSupport")}</p>
            </Notice>
          )}

          {vendor.status === "PENDING" && (
            <Notice tone="warning" icon={Clock} title={t("pendingTitle")}>
              {t("pendingWithKeys")} {t("pendingClaims")}
            </Notice>
          )}

          {vendor.status === "DOCUMENTS_REQUESTED" && (
            <Notice tone="warning" icon={FileText} title={t("documentsTitle")}>
              {vendor.rejectionReason ? (
                <p>
                  <strong>{t("teamMessage")}</strong> {vendor.rejectionReason}
                </p>
              ) : (
                <p>{t("documentsHint")}</p>
              )}
            </Notice>
          )}
        </div>
      )}

      {vendor.status === "DOCUMENTS_REQUESTED" && (
        <DocumentUploadSection
          requestedDocuments={vendor.requestedDocuments as string[]}
          uploadedDocuments={vendor.documents.map((d) => ({
            type: d.type as string,
            name: d.name,
            url: `/api/vendors/documents/view?id=${d.id}`,
          }))}
        />
      )}

      {vendor.status === "REJECTED" && !isSuspended && (
        <div className="mb-6">
          <Notice tone="danger" icon={AlertCircle} title={t("rejectedTitle")}>
            {vendor.rejectionReason ? (
              <p>
                <strong>{t("reasonLabel")}</strong> {vendor.rejectionReason}
              </p>
            ) : (
              <p>{t("rejectedHint")}</p>
            )}
          </Notice>
        </div>
      )}

      {/* ── Tableau de bord actif ── */}
      {vendor.status === "APPROVED" && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTile label={t("stats.claims")} value={totalClaims} />
            <StatTile
              label={t("stats.pending")}
              value={pendingClaims}
              tone={pendingClaims > 0 ? "warning" : "neutral"}
              hint={pendingClaims > 0 ? t("stats.toArbitrate") : t("stats.nothingToDo")}
            />
            <StatTile
              label={t("stats.approvalRate")}
              value={approvalRate !== null ? t("stats.percent", { value: approvalRate }) : t("stats.noData")}
              tone={approvalRate !== null ? "positive" : "neutral"}
              icon={CheckCircle2}
            />
            <StatTile
              label={t("stats.aiDecisions")}
              value={aiDecisions}
              tone="brand"
              icon={Cpu}
              hint={t("stats.outOf", { count: totalClaims })}
            />
          </div>

          {totalClaims > 0 && (
            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardTitle
                  aside={
                    <span className="text-[12px] tabular-nums text-faint">
                      {t("total", { count: totalClaims })}
                    </span>
                  }
                >
                  {t("statusBreakdown")}
                </CardTitle>

                <div
                  role="img"
                  aria-label={segments
                    .filter((s) => s.count > 0)
                    .map((s) => t("segmentAria", { label: s.label, count: s.count }))
                    .join(", ")}
                  className="mb-4 flex h-2 gap-px overflow-hidden rounded-full bg-page"
                >
                  {segments
                    .filter((s) => s.count > 0)
                    .map((s) => (
                      <div key={s.label} className={s.color} style={{ width: `${s.pct}%` }} />
                    ))}
                </div>

                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {segments.map((s) => (
                    <div key={s.label} className="flex items-start gap-2">
                      <span aria-hidden className={`mt-1 size-2.5 shrink-0 rounded-sm ${s.color}`} />
                      <div className="min-w-0">
                        <dt className="truncate text-[12px] text-body">{s.label}</dt>
                        <dd className="m-0 text-[14px] font-bold tabular-nums text-ink">
                          {s.count}
                          <span className="ms-1 text-[11px] font-medium text-faint">
                            {t("stats.percent", { value: Math.round(s.pct) })}
                          </span>
                        </dd>
                      </div>
                    </div>
                  ))}
                </dl>
              </Card>

              <Card>
                <CardTitle>{t("overThreshold")}</CardTitle>
                <p
                  className={`text-3xl font-extrabold tabular-nums ${
                    overThreshold > 0 ? "text-risk-high" : "text-ink"
                  }`}
                >
                  {overThreshold}
                </p>
                <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-relaxed text-body">
                  <ShieldAlert size={13} strokeWidth={1.75} className="mt-px shrink-0" aria-hidden />
                  {t("overThresholdHint", { threshold: alertThreshold })}
                </p>
                <Link
                  href="/dashboard/return-policy"
                  className={`mt-3 inline-flex rounded-control text-[12px] font-semibold text-brand-ink hover:underline ${FOCUS}`}
                >
                  {t("adjustThreshold")}
                </Link>
              </Card>
            </div>
          )}

          <Card padded={false}>
            <div className="flex items-center justify-between gap-4 border-b border-line px-6 py-4">
              <h2 className="text-[13px] font-semibold text-ink">{t("recentClaims")}</h2>
              <Link
                href="/dashboard/claims"
                className={`inline-flex items-center gap-1 rounded-control text-[12px] font-semibold text-brand-ink hover:underline ${FOCUS}`}
              >
                {t("seeAll")}
                <ChevronRight size={13} aria-hidden className="rtl:-scale-x-100" />
              </Link>
            </div>

            {recentClaims.length === 0 ? (
              <EmptyState
                icon={Inbox}
                title={t("noClaims")}
                hint={t("noClaimsHint")}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-start">
                  <caption className="sr-only">{t("recentCaption")}</caption>
                  <thead>
                    <tr className="border-b border-line">
                      {(["customer", "type", "status", "risk", "date"] as const).map((key) => (
                        <th
                          key={key}
                          scope="col"
                          className="px-6 py-3 text-start text-[12px] font-medium text-body"
                        >
                          {t(`columns.${key}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {recentClaims.map((claim) => (
                      <tr key={claim.id} className="transition-colors hover:bg-page active:bg-line">
                        <td className="px-6 py-4">
                          <p className="text-[13px] font-semibold text-ink">
                            {claim.customerName}
                          </p>
                          <p className="text-[12px] text-body">{claim.customerEmail}</p>
                        </td>
                        <td className="px-6 py-4 text-[13px] text-body">
                          {d.claimType(claim.type)}
                        </td>
                        <td className="px-6 py-4">
                          <StatusBadge
                            status={claim.status}
                            label={d.claimStatus(claim.status)}
                          />
                        </td>
                        <td className="px-6 py-4">
                          <RiskBadge score={claim.fraudScore} />
                        </td>
                        <td className="px-6 py-4 text-[12px] tabular-nums text-body">
                          {formatDate(claim.createdAt, locale)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="grid gap-4 sm:grid-cols-3">
            <NavCard
              href="/dashboard/return-policy"
              icon={FileText}
              title={t("nav.returnPolicy")}
              hint={
                vendor.returnPolicy
                  ? t("nav.policyHint", {
                      days: vendor.returnPolicy.maxClaimDays,
                      mode:
                        vendor.returnPolicy.validationMode === "AI_AUTO"
                          ? t("nav.automatic")
                          : t("nav.manual"),
                    })
                  : t("nav.notConfigured")
              }
            />
            <NavCard
              href="/dashboard/api-keys"
              icon={Key}
              title={t("nav.apiKeys")}
              hint={t("nav.apiKeysHint", { count: vendor.apiKeys.length })}
            />
            <NavCard
              href="/dashboard/claims"
              icon={Inbox}
              title={t("nav.claims")}
              hint={
                pendingClaims > 0
                  ? t("nav.pendingArbitration", { count: pendingClaims })
                  : t("total", { count: totalClaims })
              }
              badge={pendingClaims}
            />
          </div>
        </div>
      )}
    </div>
  );
}
