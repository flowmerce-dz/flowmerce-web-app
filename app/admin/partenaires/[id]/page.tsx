import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ACTIVATED_LINK } from "@/lib/partners/links";
import { isPublicPlatform, parseStoreId } from "@/lib/partners/public-platform";
import { formatDate } from "@/lib/utils";
import { ArrowLeft } from "lucide-react";
import { PartnerForm } from "../PartnerForm";
import { PartnerControls } from "../PartnerControls";
import { PARTNER_STATUS_CLASSES, PARTNER_STATUS_LABELS } from "../status";
import { CutLinkButton } from "./CutLinkButton";
import { SecretPanel } from "./SecretPanel";

export default async function AdminPartnerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  if (session.user?.role !== "ADMIN") redirect("/dashboard");

  const { id } = await params;
  // Sélection explicite : secretHash n'est jamais lu pour l'affichage.
  const partner = await prisma.partnerApp.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      logoUrl: true,
      website: true,
      clientId: true,
      redirectUris: true,
      status: true,
      createdAt: true,
      secretSetAt: true,
      links: {
        where: ACTIVATED_LINK,
        orderBy: { linkedAt: "desc" },
        select: {
          id: true,
          externalVendorId: true,
          status: true,
          linkedAt: true,
          lastUsedAt: true,
          vendor: { select: { companyName: true } },
        },
      },
    },
  });
  if (!partner) notFound();
  // Plateforme publique : pas de secret, mais des liaisons que l'admin peut couper.
  const isPublic = isPublicPlatform(partner.redirectUris);
  const canCutLinks = isPublic;

  const infoRows = [
    { label: "client_id", value: partner.clientId },
    { label: "Site web", value: partner.website ?? "—" },
    { label: "Créée le", value: formatDate(partner.createdAt) },
  ];

  const secretStatus = isPublic
    ? "Cette connexion n'a pas besoin de secret."
    : partner.secretSetAt
      ? `Généré le ${formatDate(partner.secretSetAt)}.`
      : "Pas encore généré.";

  return (
    <>
      <div className="bg-surface border-b border-line px-4 sm:px-6 py-3 sticky top-0 z-10">
        <div className="mx-auto flex max-w-6xl items-center gap-3">
          <Link href="/admin/partenaires" aria-label="Retour aux connexions" className="text-faint hover:text-ink-2">
            <ArrowLeft size={14} />
          </Link>
          <h1 className="text-sm font-semibold text-ink">{partner.name}</h1>
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${PARTNER_STATUS_CLASSES[partner.status]}`}
          >
            {PARTNER_STATUS_LABELS[partner.status]}
          </span>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 space-y-3.5">
        <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4 space-y-3">
          <dl className="flex flex-wrap gap-x-7 gap-y-2.5">
            {infoRows.map(({ label, value }) => (
              <div key={label} className="min-w-0">
                <dt className="text-[11px] leading-none text-faint">{label}</dt>
                <dd className="text-xs font-medium text-ink mt-1 leading-tight break-all">{value}</dd>
              </div>
            ))}
          </dl>
          <PartnerControls partnerId={partner.id} status={partner.status} />
        </section>

        <section aria-labelledby="secret-title" className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4 space-y-3">
          <div>
            <h2 id="secret-title" className="text-sm font-semibold text-ink">Secret</h2>
            <p className="text-xs text-muted mt-0.5">{secretStatus}</p>
          </div>
          {!isPublic && partner.status === "SUSPENDED" && (
            <p className="text-xs text-faint">Connexion suspendue : réactivez-la pour générer un secret.</p>
          )}
          {!isPublic && partner.status !== "SUSPENDED" && (
            <SecretPanel partnerId={partner.id} hasSecret={partner.secretSetAt !== null} />
          )}
        </section>

        <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4">
          <h2 className="text-sm font-semibold text-ink mb-3">Modifier</h2>
          <PartnerForm
            partnerId={partner.id}
            defaults={{
              name: partner.name,
              website: partner.website ?? "",
              logoUrl: partner.logoUrl ?? "",
              redirectUris: partner.redirectUris,
            }}
          />
        </section>

        <section className="bg-surface rounded-lg border border-line overflow-hidden">
          <h2 className="text-sm font-semibold text-ink px-4 sm:px-5 py-3">Vendeurs liés</h2>
          {partner.links.length === 0 ? (
            <p className="text-xs text-faint px-4 sm:px-5 pb-4">Aucun vendeur lié pour le moment.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-paper text-muted text-left">
                  <tr>
                    <th className="px-4 sm:px-5 py-2 font-medium">Boutique</th>
                    <th className="px-3 py-2 font-medium">ID externe</th>
                    <th className="px-3 py-2 font-medium">Statut</th>
                    <th className="px-3 py-2 font-medium">Lié le</th>
                    <th className="px-3 py-2 font-medium">Dernière utilisation</th>
                    {canCutLinks && <th className="px-3 py-2 font-medium">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {partner.links.map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 sm:px-5 py-2 font-medium text-ink">{l.vendor.companyName}</td>
                      <td className="px-3 py-2 text-ink-2 break-all">{l.externalVendorId}</td>
                      <td className="px-3 py-2 text-ink-2">{l.status === "ACTIVE" ? "Actif" : "Révoqué"}</td>
                      <td className="px-3 py-2 text-ink-2">{formatDate(l.linkedAt)}</td>
                      <td className="px-3 py-2 text-ink-2">{l.lastUsedAt ? formatDate(l.lastUsedAt) : "—"}</td>
                      {canCutLinks && (
                        <td className="px-3 py-2 text-ink-2">
                          {l.status === "ACTIVE" ? (
                            <CutLinkButton
                              partnerId={partner.id}
                              linkId={l.id}
                              store={`${l.vendor.companyName} (${parseStoreId(l.externalVendorId)?.storeUrl ?? l.externalVendorId})`}
                            />
                          ) : (
                            "—"
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
