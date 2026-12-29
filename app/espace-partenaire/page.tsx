import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { BookOpen, LogOut } from "lucide-react";
import { PORTAL_COOKIE, readPortalSession } from "@/lib/partners/portal";
import { PortalFrame } from "@/components/partners/portal/PortalFrame";
import { SecretPanel } from "@/components/partners/portal/SecretPanel";
import { BTN_SECONDARY, CARD } from "@/components/partners/portal/ui";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";
import { logoutAction } from "./actions";

export const metadata: Metadata = {
  title: "Espace partenaire | Flowmerce",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

const STATUS = {
  PENDING: { label: "En attente de validation", cls: "bg-warning-soft text-warning border-warning-line",
    hint: "Vous pouvez déjà générer votre secret et préparer l’intégration. Les appels seront acceptés dès la validation par Flowmerce." },
  APPROVED: { label: "Validée", cls: "bg-success-soft text-success border-success-line", hint: null },
  SUSPENDED: { label: "Suspendue", cls: "bg-error-soft text-error border-error-line",
    hint: "Les appels de votre plateforme sont refusés. Contactez Flowmerce." },
} as const;

function formatDate(d: Date): string {
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "short", timeZone: "Africa/Algiers" }).format(d);
}

export default async function PartnerPortalPage() {
  const session = await readPortalSession((await cookies()).get(PORTAL_COOKIE)?.value);
  if (!session) redirect("/espace-partenaire/connexion");
  const { partner } = session;
  const status = STATUS[partner.status];

  return (
    <PortalFrame>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-[13px] font-semibold text-brand-ink">Espace partenaire</p>
          <h1 className="mt-1 text-3xl sm:text-4xl font-extrabold tracking-[-0.03em] text-ink">{partner.name}</h1>
          <span className={`mt-3 inline-flex rounded border px-2 py-0.5 text-xs font-medium ${status.cls}`}>{status.label}</span>
        </div>
        <form action={logoutAction}>
          <button type="submit" className={BTN_SECONDARY}>
            <LogOut size={15} aria-hidden /> Se déconnecter
          </button>
        </form>
      </div>
      {status.hint && <p className="mt-4 text-[14px] text-body leading-relaxed">{status.hint}</p>}

      <section className={`mt-8 ${CARD}`}>
        <h2 className="text-lg font-bold text-ink">Identifiants</h2>
        <dl className="mt-4 space-y-4 text-[14px]">
          <div>
            <dt className="text-[13px] font-semibold text-ink">client_id</dt>
            <dd className="mt-1"><code dir="ltr" className="break-all rounded bg-page px-2 py-1 font-mono text-[13px] text-ink">{partner.clientId}</code></dd>
          </div>
          <div>
            <dt className="text-[13px] font-semibold text-ink">Adresses de retour</dt>
            <dd className="mt-1">
              {partner.redirectUris.length === 0 ? (
                <span className="text-faint">Aucune adresse enregistrée.</span>
              ) : (
                <ul className="list-none space-y-1 p-0">
                  {partner.redirectUris.map((u) => (
                    <li key={u}><code dir="ltr" className="break-all font-mono text-[13px] text-ink">{u}</code></li>
                  ))}
                </ul>
              )}
              <p className="mt-1.5 text-xs text-faint">Pour les modifier, écrivez à Flowmerce : elles protègent la connexion de vos vendeurs.</p>
            </dd>
          </div>
        </dl>
      </section>

      <section className={`mt-6 ${CARD}`}>
        <h2 className="text-lg font-bold text-ink">client_secret</h2>
        <p className="mt-2 text-[14px] text-body leading-relaxed">
          {partner.secretSetAt
            ? `Dernier secret généré le ${formatDate(partner.secretSetAt)}. Flowmerce n’en garde que l’empreinte : il ne peut pas être réaffiché.`
            : "Aucun secret généré pour l’instant. Il ne sera affiché qu’une fois : prévoyez de l’enregistrer aussitôt dans le gestionnaire de secrets de votre serveur."}
        </p>
        <p className="mt-2 mb-5 text-[13px] text-faint leading-relaxed">
          Gardez-le uniquement côté serveur. En cas de doute (fuite, départ d’un développeur), générez-en un nouveau :
          l’ancien cessera aussitôt de fonctionner.
        </p>
        <SecretPanel hasSecret={Boolean(partner.secretSetAt)} suspended={partner.status === "SUSPENDED"} email={session.email} />
      </section>

      {/* Le guide est une page du programme partenaires : masqué avec lui (lib/partner-program.ts). */}
      {PARTNER_PROGRAM_ENABLED && (
        <section className={`mt-6 ${CARD}`}>
          <h2 className="text-lg font-bold text-ink">Intégration</h2>
          <p className="mt-2 mb-4 text-[14px] text-body leading-relaxed">
            Le guide décrit la connexion des vendeurs, l’échange du code contre leur clé API et l’ouverture de leur tableau de bord.
          </p>
          <Link href="/docs/developpeurs/partenaires" className={BTN_SECONDARY}>
            <BookOpen size={15} aria-hidden /> Lire le guide de connexion des plateformes
          </Link>
        </section>
      )}
    </PortalFrame>
  );
}
