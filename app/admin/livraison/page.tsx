// /admin/livraison — documentation interne des API et webhooks des sociétés
// de livraison intégrées. Une ligne par transporteur : comment Flowmerce suit
// ses colis, l'accès à son API, et ses documents (docs/livraison/*.md).

import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FileText } from "lucide-react";
import { getSessionServer } from "@/lib/getSession";
import { DELIVERY_PROVIDERS, DELIVERY_PROVIDER_KEYS } from "@/lib/delivery/providers";
import { CARRIER_API_SUMMARIES, DELIVERY_DOCS } from "@/lib/delivery/docs";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const BADGE = "inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold";

export default async function AdminDeliveryDocsPage() {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  if (session.user?.role !== "ADMIN") redirect("/dashboard");

  return (
    <div className="w-full max-w-4xl p-5 sm:p-10">
      <header className="mb-8">
        <h1 className="text-xl font-bold tracking-[-0.015em] text-ink">API livraison</h1>
        <p className="mt-1.5 text-[13px] text-body">
          Documentation des API et webhooks des sociétés de livraison intégrées.
        </p>
      </header>

      <ul className="m-0 list-none divide-y divide-line overflow-hidden rounded-card border border-line bg-surface p-0">
        {DELIVERY_PROVIDER_KEYS.map((provider) => {
          const info = DELIVERY_PROVIDERS[provider];
          const api = CARRIER_API_SUMMARIES[provider];
          return (
            <li key={provider} className="px-5 py-5 sm:px-6">
              <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4">
                <span
                  aria-hidden
                  className={`relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-control bg-surface ${
                    "bleed" in info.logo ? "" : `border border-line ${"tight" in info.logo ? "p-0.5" : "p-1.5"}`
                  }`}
                >
                  <Image src={info.logo.src} alt="" width={44} height={44} className="size-full object-contain" />
                </span>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <h2 className="text-[15px] font-semibold text-ink">{info.label}</h2>
                    {api.tracking === "webhook" ? (
                      <span className={`${BADGE} bg-success-soft text-success`}>Suivi par webhook</span>
                    ) : (
                      <span className={`${BADGE} bg-page text-body`}>Suivi par interrogation</span>
                    )}
                  </div>

                  <dl className="m-0 mt-3 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] text-[13px] sm:grid-cols-[9rem_minmax(0,1fr)]">
                    <dt className="border-b border-line py-1.5 pr-4 text-body">URL de base</dt>
                    <dd className="m-0 min-w-0 break-all border-b border-line py-1.5 font-mono text-[12px] text-ink">
                      {api.baseUrl}
                    </dd>
                    <dt className="border-b border-line py-1.5 pr-4 text-body">Authentification</dt>
                    <dd className="m-0 min-w-0 border-b border-line py-1.5 font-mono text-[12px] text-ink">
                      {api.auth}
                    </dd>
                    <dt className="py-1.5 pr-4 text-body">Webhooks</dt>
                    <dd className="m-0 min-w-0 py-1.5 text-ink">{api.webhooks}</dd>
                  </dl>

                  <ul className="m-0 mt-4 flex list-none flex-wrap gap-2 p-0">
                    {api.docs.map((slug) => (
                      <li key={slug}>
                        <Link
                          href={`/admin/livraison/${slug}`}
                          className={`inline-flex items-center gap-2 rounded-control border border-line bg-surface px-3.5 py-2 text-[13px] font-semibold text-ink transition-[border-color,transform] hover:border-brand/40 active:translate-y-px ${FOCUS}`}
                        >
                          <FileText size={15} strokeWidth={1.75} aria-hidden className="text-faint" />
                          {DELIVERY_DOCS[slug].label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
