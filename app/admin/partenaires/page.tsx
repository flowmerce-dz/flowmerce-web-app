import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import Link from "next/link";
import { formatDate } from "@/lib/utils";
import { Plug } from "lucide-react";
import { PartnerForm } from "./PartnerForm";
import { PARTNER_STATUS_CLASSES, PARTNER_STATUS_LABELS } from "./status";
import { PartnerTabs } from "./tabs";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";

export default async function AdminPartnersPage() {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  if (session.user?.role !== "ADMIN") redirect("/dashboard");

  // Candidatures : seulement si le programme partenaires est ouvert (lib/partner-program.ts).
  const newApplications = PARTNER_PROGRAM_ENABLED
    ? await prisma.partnerApplication.count({ where: { status: "NEW" } })
    : 0;
  const partners = await prisma.partnerApp.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      status: true,
      createdAt: true,
      _count: { select: { links: { where: { status: "ACTIVE" } } } },
    },
  });

  return (
    <>
      <div className="bg-surface border-b border-line px-4 sm:px-6 py-3 sticky top-0 z-10">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-ink">Applications</h1>
            <p className="text-xs text-muted mt-0.5">
              Gérez les applications qui connectent les boutiques à Flowmerce.
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-faint">
            <Plug size={12} />
            <span>{partners.length} application{partners.length !== 1 ? "s" : ""}</span>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 space-y-3.5">
        <PartnerTabs active="apps" newCount={newApplications} />
        {partners.length === 0 ? (
          <div className="bg-surface rounded-lg border border-dashed border-line py-12 text-center">
            <Plug size={24} className="mx-auto text-edge mb-2" />
            <p className="text-sm font-medium text-muted">Aucune application</p>
            <p className="text-xs text-faint mt-1">Créez-en une avec le formulaire ci-dessous.</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {partners.map((p) => (
              <div
                key={p.id}
                className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2"
              >
                <p className="text-sm font-semibold text-ink">{p.name}</p>
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${PARTNER_STATUS_CLASSES[p.status]}`}
                >
                  {PARTNER_STATUS_LABELS[p.status]}
                </span>
                <span className="text-xs text-muted">
                  {p._count.links} lien{p._count.links !== 1 ? "s" : ""} actif{p._count.links !== 1 ? "s" : ""}
                </span>
                <span className="text-xs text-faint">Créée le {formatDate(p.createdAt)}</span>
                <Link
                  href={`/admin/partenaires/${p.id}`}
                  className="ml-auto text-xs font-medium text-brand-ink hover:text-ink transition-colors"
                >
                  Voir le détail
                </Link>
              </div>
            ))}
          </div>
        )}

        <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4">
          <h2 className="text-sm font-semibold text-ink mb-3">Nouvelle application</h2>
          <PartnerForm />
        </section>
      </div>
    </>
  );
}
