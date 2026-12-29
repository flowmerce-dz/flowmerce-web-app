import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Mail, Phone } from "lucide-react";
import { getSessionServer } from "@/lib/getSession";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";
import { prisma } from "@/lib/prisma";
import { formatDate } from "@/lib/utils";
import { APPLICATION_STATUS_LABELS, TECHNOLOGY_LABELS } from "@/lib/partners/applications";
import { APPLICATION_STATUS_CLASSES } from "../../status";
import { PartnerForm } from "../../PartnerForm";
import { updateApplicationAction } from "../actions";

export const dynamic = "force-dynamic";

const BTN =
  "inline-flex items-center rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-2 transition-colors hover:border-edge hover:text-ink";

export default async function AdminPartnerApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  // Candidatures : programme partenaires masqué (lib/partner-program.ts).
  if (!PARTNER_PROGRAM_ENABLED) notFound();
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  if (session.user?.role !== "ADMIN") redirect("/dashboard");

  const { id } = await params;
  const a = await prisma.partnerApplication.findUnique({ where: { id } });
  if (!a) notFound();

  const LANG: Record<string, string> = { ar: "Arabe", en: "Anglais", fr: "Français" };
  const rows = [
    { label: "Entreprise", value: a.companyName },
    { label: "Site web", value: a.website, href: a.website },
    { label: "Contact", value: a.contactName },
    { label: "E-mail", value: a.email, href: `mailto:${a.email}` },
    { label: "Téléphone", value: a.phone ?? "—", href: a.phone ? `tel:${a.phone.replace(/[^\d+]/g, "")}` : undefined },
    { label: "Boutiques", value: a.shopCount },
    { label: "Technologie", value: TECHNOLOGY_LABELS[a.technology as keyof typeof TECHNOLOGY_LABELS] ?? a.technology },
    { label: "Langue", value: LANG[a.locale] ?? a.locale },
    { label: "Reçue le", value: formatDate(a.createdAt) },
  ];

  const statusButton = (status: "NEW" | "CONTACTED" | "DECLINED", label: string) =>
    a.status !== status && (
      <form action={updateApplicationAction}>
        <input type="hidden" name="id" value={a.id} />
        <input type="hidden" name="status" value={status} />
        <button type="submit" className={BTN}>{label}</button>
      </form>
    );

  return (
    <>
      <div className="bg-surface border-b border-line px-4 sm:px-6 py-3 sticky top-0 z-10">
        <div className="mx-auto flex max-w-6xl items-center gap-3">
          <Link href="/admin/partenaires/demandes" aria-label="Retour aux candidatures" className="text-faint hover:text-ink-2">
            <ArrowLeft size={14} />
          </Link>
          <h1 className="text-sm font-semibold text-ink">{a.platformName}</h1>
          <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${APPLICATION_STATUS_CLASSES[a.status]}`}>
            {APPLICATION_STATUS_LABELS[a.status]}
          </span>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 grid gap-3.5 lg:grid-cols-3">
        <div className="space-y-3.5 lg:col-span-2">
          <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4">
            <h2 className="text-sm font-semibold text-ink mb-3">Candidature</h2>
            <dl className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
              {rows.map((r) => (
                <div key={r.label}>
                  <dt className="text-xs text-faint">{r.label}</dt>
                  <dd className="text-sm text-ink break-words">
                    {r.href ? (
                      <a
                        href={r.href}
                        {...(r.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                        className="text-brand-ink hover:text-ink"
                      >
                        {r.value}
                      </a>
                    ) : (
                      r.value
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4">
            <h2 className="text-sm font-semibold text-ink mb-2">Projet</h2>
            <p dir="auto" className="text-sm text-ink-2 leading-relaxed whitespace-pre-wrap">{a.message}</p>
          </section>

          {!a.partnerAppId && a.status !== "DECLINED" && (
            <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4">
              <h2 className="text-sm font-semibold text-ink mb-1">Accepter la candidature</h2>
              <p className="text-xs text-muted mb-3">
                Crée l&apos;application (en attente de validation, sans secret) et envoie au partenaire le lien
                d&apos;activation de son espace, où il générera lui-même son client_secret. Les adresses de retour
                sont celles que le partenaire vous a communiquées.
              </p>
              <PartnerForm
                applicationId={a.id}
                defaults={{
                  name: a.platformName,
                  contactEmail: a.email,
                  website: a.website,
                  logoUrl: "",
                  redirectUris: [],
                }}
              />
            </section>
          )}
        </div>

        <div className="space-y-3.5">
          <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4">
            <h2 className="text-sm font-semibold text-ink mb-3">Suivi</h2>
            <div className="flex flex-wrap gap-2">
              <a href={`mailto:${a.email}`} className={BTN}>
                <Mail size={12} className="me-1.5" aria-hidden /> Écrire
              </a>
              {a.phone && (
                <a href={`tel:${a.phone.replace(/[^\d+]/g, "")}`} className={BTN}>
                  <Phone size={12} className="me-1.5" aria-hidden /> Appeler
                </a>
              )}
            </div>
            {a.status !== "ACCEPTED" && (
              <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
                {statusButton("CONTACTED", "Marquer contactée")}
                {statusButton("DECLINED", "Refuser")}
                {statusButton("NEW", "Remettre en nouvelle")}
              </div>
            )}
            {a.partnerAppId && (
              <Link
                href={`/admin/partenaires/${a.partnerAppId}`}
                className="mt-3 inline-flex text-xs font-medium text-brand-ink hover:text-ink"
              >
                Ouvrir l&apos;application créée →
              </Link>
            )}
          </section>

          <section className="bg-surface rounded-lg border border-line px-4 sm:px-5 py-4">
            <h2 className="text-sm font-semibold text-ink mb-2">Note interne</h2>
            <form action={updateApplicationAction}>
              <input type="hidden" name="id" value={a.id} />
              <textarea
                name="adminNote"
                defaultValue={a.adminNote ?? ""}
                maxLength={4000}
                rows={5}
                className="w-full rounded-md border border-line px-3 py-2 text-sm text-ink focus:border-accent/60 focus:outline-none"
                placeholder="Échanges, décision, prochaine étape…"
              />
              <button type="submit" className={`${BTN} mt-2`}>Enregistrer la note</button>
            </form>
            <p className="mt-2 text-xs text-faint">Visible des seuls administrateurs.</p>
          </section>
        </div>
      </div>
    </>
  );
}
