// /admin/livraison/[doc] — lecture d'un document de docs/livraison/.
//
// Le slug est cherché dans le registre (lib/delivery/docs) : aucun chemin de
// fichier ne vient de l'URL. Le Markdown est rendu côté serveur, texte
// échappé (lib/docs/markdown), avec un sommaire des titres 2 et 3.

import { readFile } from "node:fs/promises";
import path from "node:path";
import Image from "next/image";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getSessionServer } from "@/lib/getSession";
import { DELIVERY_PROVIDERS, DELIVERY_PROVIDER_KEYS } from "@/lib/delivery/providers";
import { CARRIER_API_SUMMARIES, DELIVERY_DOCS, isDeliveryDocSlug } from "@/lib/delivery/docs";
import { renderMarkdown, type DocHeading } from "@/lib/docs/markdown";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

function TocList({ items }: { items: DocHeading[] }) {
  return (
    <ol className="m-0 list-none space-y-0.5 border-l border-line p-0 text-[13px] max-lg:mx-4 max-lg:mb-3">
      {items.map((h) => (
        <li key={h.id}>
          <a
            href={`#${h.id}`}
            className={`-ml-px block border-l border-transparent py-1 pl-3 text-body hover:border-brand hover:text-ink active:opacity-70 ${FOCUS}`}
          >
            {h.text}
          </a>
        </li>
      ))}
    </ol>
  );
}

export default async function AdminDeliveryDocPage({
  params,
}: {
  params: Promise<{ doc: string }>;
}) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  if (session.user?.role !== "ADMIN") redirect("/dashboard");

  const { doc: slug } = await params;
  if (!isDeliveryDocSlug(slug)) notFound();

  const source = await readFile(
    path.join(process.cwd(), "docs", "livraison", DELIVERY_DOCS[slug].file),
    "utf8",
  ).catch(() => null);
  if (source === null) notFound();

  const doc = renderMarkdown(source);
  const toc = doc.headings.filter((h) => h.depth === 2);
  const carriers = DELIVERY_PROVIDER_KEYS.filter((p) =>
    (CARRIER_API_SUMMARIES[p].docs as readonly string[]).includes(slug),
  );

  return (
    <div className="mx-auto w-full max-w-6xl p-5 sm:p-10">
      <Link
        href="/admin/livraison"
        className={`inline-flex items-center gap-1.5 rounded-control text-[13px] font-medium text-body hover:text-ink active:opacity-70 ${FOCUS}`}
      >
        <ArrowLeft size={14} aria-hidden />
        API livraison
      </Link>

      <header className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line pb-6">
        <div className="flex -space-x-2">
          {carriers.map((p) => {
            const logo = DELIVERY_PROVIDERS[p].logo;
            return (
              <span
                key={p}
                aria-hidden
                className={`relative flex size-10 items-center justify-center overflow-hidden rounded-control bg-surface ring-2 ring-surface ${
                  "bleed" in logo ? "" : `border border-line ${"tight" in logo ? "p-0.5" : "p-1.5"}`
                }`}
              >
                <Image src={logo.src} alt="" width={40} height={40} className="size-full object-contain" />
              </span>
            );
          })}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold tracking-[-0.015em] text-ink [overflow-wrap:break-word]">
            {doc.title ?? DELIVERY_DOCS[slug].label}
          </h1>
          <p className="mt-1 text-[13px] text-body">
            {carriers.map((p) => DELIVERY_PROVIDERS[p].label).join(", ")} : {DELIVERY_DOCS[slug].label}
          </p>
        </div>
      </header>

      <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-[13rem_minmax(0,1fr)]">
        {toc.length > 0 && (
          <>
            {/* Mobile : sommaire replié, pour que le document commence au premier écran. */}
            <details className="rounded-control border border-line bg-surface lg:hidden">
              <summary className={`cursor-pointer list-none px-4 py-3 text-[13px] font-semibold text-ink active:opacity-70 ${FOCUS}`}>
                Sommaire
              </summary>
              <TocList items={toc} />
            </details>
            <nav aria-label="Sommaire" className="hidden lg:sticky lg:top-6 lg:block lg:self-start">
              <p className="mb-2 text-[12px] font-medium text-faint">Sommaire</p>
              <TocList items={toc} />
            </nav>
          </>
        )}

        {/* HTML produit par lib/docs/markdown : tout le texte du document y est échappé. */}
        <article className="doc-prose" dangerouslySetInnerHTML={{ __html: doc.html }} />
      </div>
    </div>
  );
}
