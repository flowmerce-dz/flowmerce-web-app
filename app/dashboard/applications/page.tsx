// app/dashboard/applications/page.tsx — Flowmerce
//
// Applications → plateformes partenaires connectées au compte du vendeur, avec
// la possibilité de les déconnecter (spec §10). Le vendeur est résolu depuis la
// SESSION, jamais depuis l'URL.

import { redirect } from "next/navigation";
import { Plug } from "lucide-react";
import { getSessionServer } from "@/lib/getSession";
import { listVendorLinks } from "@/lib/partners/links";
import { prisma } from "@/lib/prisma";
import { formatDate } from "@/lib/utils";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { vendorIntegration } from "@/lib/vendor-integration";
import { Card, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { DisconnectButton } from "./DisconnectButton";

const initials = (name: string) => name.trim().slice(0, 2).toUpperCase() || "?";

export default async function ApplicationsPage() {
  await checkVendorAccess({ allowBlocked: true });
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  // Compte intégré par clés API, sans plateforme reliée : pas de page « Applications ».
  if (!(await vendorIntegration(session.user.id)).applications) redirect("/dashboard");

  const vendor = await prisma.vendor.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  });
  if (!vendor) redirect("/dashboard");

  const links = await listVendorLinks(vendor.id);
  const active = links.filter((l) => l.status === "ACTIVE").length;

  return (
    <div className="w-full max-w-3xl p-5 sm:p-10">
      <PageHeader
        title="Applications"
        subtitle={`${active} plateforme${active !== 1 ? "s" : ""} connectée${active !== 1 ? "s" : ""}.`}
      />

      {links.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={Plug}
            title="Aucune application connectée"
            hint="Les plateformes partenaires se connectent à votre compte depuis leur propre interface. Elles apparaîtront ici une fois liées."
          />
        </Card>
      ) : (
        <Card padded={false}>
          <ul className="divide-y divide-line list-none m-0 p-0">
            {links.map((link) => {
              const app = link.partnerApp;
              const isActive = link.status === "ACTIVE";
              return (
                <li key={link.id} className="flex items-start gap-4 p-6">
                  {app.logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={app.logoUrl}
                      alt=""
                      className="size-10 shrink-0 rounded-control border border-line object-contain"
                    />
                  ) : (
                    <span
                      aria-hidden
                      className="flex size-10 shrink-0 items-center justify-center rounded-control bg-brand-soft text-[13px] font-bold text-brand-ink"
                    >
                      {initials(app.name)}
                    </span>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[14px] font-bold text-ink">{app.name}</p>
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          isActive ? "bg-success-soft text-success" : "bg-page text-body"
                        }`}
                      >
                        {isActive ? "Active" : "Déconnectée"}
                      </span>
                      {app.status === "SUSPENDED" && (
                        <span className="inline-flex items-center rounded-full bg-warning-soft px-2.5 py-1 text-[11px] font-semibold text-warning">
                          Plateforme suspendue
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[12px] text-body">
                      Liée le {formatDate(link.linkedAt)}
                      {" · "}
                      {link.lastUsedAt
                        ? `Dernière utilisation ${formatDate(link.lastUsedAt)}`
                        : "Dernière utilisation : Jamais"}
                      {!isActive && link.revokedAt && ` · Déconnectée le ${formatDate(link.revokedAt)}`}
                    </p>
                  </div>

                  {isActive && <DisconnectButton linkId={link.id} name={app.name} />}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
