import Link from "next/link";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

export const LEGAL_LINK = `font-semibold text-accent underline decoration-1 underline-offset-4 hover:text-accent-hover rounded-control ${FOCUS}`;

export type LegalSection = { id: string; title: string; body: React.ReactNode };

export function LegalList({ items }: { items: React.ReactNode[] }) {
  return (
    <ul className="list-disc space-y-2 pl-5 marker:text-muted">
      {items.map((item, i) => (
        <li key={i} className="pl-1">{item}</li>
      ))}
    </ul>
  );
}

export function LegalSubtitle({ children }: { children: React.ReactNode }) {
  return <h3 className="pt-4 text-md first:pt-0">{children}</h3>;
}

/**
 * Page de texte juridique : ouverture, sommaire ancré et sections numérotées.
 * Commune à la politique de confidentialité et aux conditions d'utilisation.
 */
export function LegalPage({
  title,
  updatedAt,
  intro,
  sections,
  related,
}: {
  title: string;
  updatedAt: { iso: string; label: string };
  intro: string;
  /** Le sommaire et les sections viennent de cette seule liste. */
  sections: LegalSection[];
  /** L'autre page juridique, proposée en fin de texte. */
  related: { label: string; href: string };
}) {
  return (
    <div className="site min-h-dvh">
      <SiteHeader />

      <main>
        <section className="bg-paper-2 pt-[calc(var(--nav-height)+var(--section-gap-s))] pb-(--section-gap-s)">
          <div className="frame">
            <h1>{title}</h1>
            <p className="mt-6 text-sm text-muted">
              Dernière mise à jour : <time dateTime={updatedAt.iso}>{updatedAt.label}</time>
            </p>
            <p className="lead mt-4 text-ink-2">{intro}</p>
          </div>
        </section>

        <div className="frame grid grid-cols-1 gap-y-12 py-(--section-gap-s) lg:grid-cols-12 lg:gap-x-8">
          {/* Défile seul si l'écran est plus bas que le sommaire. */}
          <nav
            aria-labelledby="sommaire"
            className="min-w-0 lg:sticky lg:top-24 lg:col-span-4 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto"
          >
            <h2 id="sommaire" className="text-md">Sommaire</h2>
            <ol className="m-0 mt-3 list-none border-t border-rule p-0">
              {sections.map((s) => (
                <li key={s.id} className="border-b border-rule">
                  <a
                    href={`#${s.id}`}
                    className={`flex min-h-11 items-center py-2 text-sm leading-snug text-ink-2 transition-colors duration-(--dur-short) hover:text-ink rounded-control focus-visible:-outline-offset-2 ${FOCUS}`}
                  >
                    {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          <div className="min-w-0 max-w-[68ch] space-y-14 lg:col-span-7 lg:col-start-6">
            {sections.map((s) => (
              <section key={s.id} id={s.id} aria-labelledby={`${s.id}-titre`}>
                <h2 id={`${s.id}-titre`} className="text-title">{s.title}</h2>
                <div className="mt-5 space-y-4 text-ink-2">{s.body}</div>
              </section>
            ))}
            <p className="border-t border-rule pt-6 text-ink-2">
              Voir aussi :{" "}
              <Link href={related.href} className={LEGAL_LINK}>{related.label}</Link>
            </p>
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
