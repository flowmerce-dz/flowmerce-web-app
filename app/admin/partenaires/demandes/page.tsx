import Link from "next/link";
import { redirect } from "next/navigation";
import { notFound } from "next/navigation";
import { Inbox } from "lucide-react";
import type { PartnerApplicationStatus } from "@prisma/client";
import { getSessionServer } from "@/lib/getSession";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";
import { prisma } from "@/lib/prisma";
import { formatDate } from "@/lib/utils";
import { APPLICATION_STATUS_LABELS, TECHNOLOGY_LABELS } from "@/lib/partners/applications";
import { APPLICATION_STATUS_CLASSES } from "../status";
import { PartnerTabs } from "../tabs";

export const dynamic = "force-dynamic";

const FILTERS: { key: PartnerApplicationStatus | "ALL"; label: string }[] = [
  { key: "ALL", label: "Toutes" },
  { key: "NEW", label: "Nouvelles" },
  { key: "CONTACTED", label: "Contactées" },
  { key: "ACCEPTED", label: "Acceptées" },
  { key: "DECLINED", label: "Refusées" },
];

export default async function AdminPartnerApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ statut?: string }>;
}) {
  // Candidatures : programme partenaires masqué (lib/partner-program.ts).
  if (!PARTNER_PROGRAM_ENABLED) notFound();
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  if (session.user?.role !== "ADMIN") redirect("/dashboard");

  const { statut } = await searchParams;
  const filter = FILTERS.find((f) => f.key === statut)?.key ?? "ALL";

  const [applications, newCount] = await Promise.all([
    prisma.partnerApplication.findMany({
      where: filter === "ALL" ? {} : { status: filter },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true, companyName: true, platformName: true, shopCount: true,
        technology: true, status: true, createdAt: true,
      },
    }),
    prisma.partnerApplication.count({ where: { status: "NEW" } }),
  ]);

  return (
    <>
      <div className="bg-surface border-b border-line px-4 sm:px-6 py-3 sticky top-0 z-10">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-ink">Candidatures partenaires</h1>
            <p className="text-xs text-muted mt-0.5">
              Reçues depuis la page publique « Devenir partenaire ».
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-faint">
            <Inbox size={12} />
            <span>{newCount} nouvelle{newCount !== 1 ? "s" : ""}</span>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 space-y-3.5">
        <PartnerTabs active="applications" newCount={newCount} />

        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <Link
              key={f.key}
              href={f.key === "ALL" ? "/admin/partenaires/demandes" : `/admin/partenaires/demandes?statut=${f.key}`}
              aria-current={filter === f.key ? "page" : undefined}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                filter === f.key
                  ? "border-warning-line bg-warning-soft text-warning"
                  : "border-line bg-surface text-ink-2 hover:text-ink"
              }`}
            >
              {f.label}
            </Link>
          ))}
        </div>

        {applications.length === 0 ? (
          <div className="bg-surface rounded-lg border border-dashed border-line py-12 text-center">
            <Inbox size={24} className="mx-auto text-edge mb-2" />
            <p className="text-sm font-medium text-muted">Aucune candidature</p>
            <p className="text-xs text-faint mt-1">Les candidatures envoyées depuis /devenir-partenaire apparaissent ici.</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {applications.map((a) => (
              <div
                key={a.id}
                className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2"
              >
                <p className="text-sm font-semibold text-ink">{a.platformName}</p>
                <span className="text-xs text-muted">{a.companyName}</span>
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${APPLICATION_STATUS_CLASSES[a.status]}`}
                >
                  {APPLICATION_STATUS_LABELS[a.status]}
                </span>
                <span className="text-xs text-muted">
                  {a.shopCount} boutiques · {TECHNOLOGY_LABELS[a.technology as keyof typeof TECHNOLOGY_LABELS] ?? a.technology}
                </span>
                <span className="text-xs text-faint">Reçue le {formatDate(a.createdAt)}</span>
                <Link
                  href={`/admin/partenaires/demandes/${a.id}`}
                  className="ml-auto text-xs font-medium text-brand-ink hover:text-ink transition-colors"
                >
                  Voir le détail
                </Link>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
