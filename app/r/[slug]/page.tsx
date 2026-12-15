// /r/[slug] — portail de retour sans compte d'un marchand.
//
// Le client retrouve son colis (n° de suivi + téléphone + email), choisit le
// produit à retourner, puis continue sur le formulaire de retour existant
// (/return/<token>). Logique : lib/services/public-return.ts.
//
// Slug inconnu : 404. Compte non approuvé, ou marchand sans transporteur
// capable de retrouver un colis par son n° de suivi : message « indisponible ».

import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { Store } from "lucide-react";
import { findPortalVendor, PORTAL_MESSAGES } from "@/lib/services/public-return";
import { carrierChoices, type CarrierChoice } from "@/lib/delivery/carrier-choice";
import { PortalForm } from "./PortalForm";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const vendor = await findPortalVendor(slug);
  return {
    title: vendor.status === "not_found" ? "Boutique introuvable" : `Retour d’un article — ${vendor.companyName}`,
    // Lien diffusé par le marchand à ses clients, pas une page à référencer.
    robots: { index: false, follow: false },
  };
}

export default async function PublicReturnPage({ params }: Props) {
  const { slug } = await params;
  const vendor = await findPortalVendor(slug);
  if (vendor.status === "not_found") notFound();

  // « Société de livraison » : seulement les transporteurs réellement
  // interrogés par la recherche, et à partir de deux. Base en panne : pas de
  // liste, la recherche interroge de toute façon tous les transporteurs.
  const carriers: CarrierChoice[] = vendor.status === "open"
    ? await carrierChoices(vendor.vendorId, vendor.providers).catch(() => [])
    : [];

  return (
    <div className="min-h-dvh bg-page font-sans text-ink">
      <header className="border-b border-line bg-surface px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-xl flex-wrap items-center justify-between gap-3">
          <Image src="/logos/logo-lockup.svg" alt="Flowmerce" width={132} height={26} priority />
          <div className="min-w-0 text-right">
            <p className="text-[12px] text-faint">Boutique partenaire</p>
            <p className="mt-0.5 truncate text-[14px] font-semibold text-ink">{vendor.companyName}</p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-xl space-y-5 px-4 py-8 sm:px-6">
        <div>
          <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink">Retourner un article</h1>
          <p className="mt-1.5 text-[14px] text-body">
            Sans compte : votre numéro de suivi et le téléphone de la commande suffisent.
          </p>
        </div>

        {vendor.status === "closed" ? (
          <section className="rounded-card border border-line bg-surface p-6 text-center">
            <span
              aria-hidden
              className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-page"
            >
              <Store size={22} className="text-faint" />
            </span>
            <h2 className="text-[15px] font-semibold text-ink">Demande en ligne indisponible</h2>
            <p className="mt-1.5 text-[14px] text-body">{PORTAL_MESSAGES.CLOSED}</p>
          </section>
        ) : (
          <PortalForm slug={slug} carriers={carriers} />
        )}

        <p className="text-center text-[12px] text-faint">
          Vos informations servent uniquement à retrouver votre colis et à traiter votre demande.
        </p>
      </main>
    </div>
  );
}
