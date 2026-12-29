import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BookOpen, KeyRound, Plug } from "lucide-react";
import { pageMetadata } from "@/lib/seo";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { PartnerApplyForm, type PartnerApplyTexts } from "@/components/partners/PartnerApplyForm";
import { SHOP_COUNTS, TECHNOLOGY_LABELS, TECHNOLOGIES } from "@/lib/partners/applications";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";

// /devenir-partenaire — candidature des plateformes e-commerce. Même mise en
// page que /contact : argumentaire à gauche, formulaire à droite.
// 404 tant que le programme partenaires est masqué (lib/partner-program.ts).

export const metadata: Metadata = PARTNER_PROGRAM_ENABLED ? pageMetadata({
  title: "Devenir partenaire",
  description:
    "Vous éditez une plateforme e-commerce ? Proposez Flowmerce à vos vendeurs : gestion des retours, anti-fraude et connexion en un clic.",
  path: "/devenir-partenaire",
}) : {};

const STROKE = 1.75;

const POINTS = [
  {
    icon: Plug,
    title: "Connexion en un clic",
    desc: "Vos vendeurs relient leur boutique à Flowmerce depuis votre interface, sans copier de clé.",
  },
  {
    icon: KeyRound,
    title: "Accès sous votre contrôle",
    desc: "Chaque vendeur autorise la connexion ; vous pouvez la révoquer à tout moment.",
  },
  {
    icon: BookOpen,
    title: "Documentation publique",
    desc: "Le guide de connexion des plateformes est consultable avant de candidater.",
  },
];

const SHOP_COUNT_LABELS: Record<(typeof SHOP_COUNTS)[number], string> = {
  "1-10": "1 à 10",
  "11-50": "11 à 50",
  "51-200": "51 à 200",
  "200+": "Plus de 200",
};

const TEXTS: PartnerApplyTexts = {
  honeypot: "Ne pas remplir",
  companyName: "Entreprise",
  platformName: "Nom de la plateforme",
  website: "Site web",
  websiteHint: "L’adresse de votre plateforme, par exemple https://maplateforme.com",
  contactName: "Votre nom",
  email: "E-mail professionnel",
  phone: "Téléphone",
  optional: "(facultatif)",
  shopCount: "Nombre de boutiques sur votre plateforme",
  technology: "Technologie de votre plateforme",
  choose: "Choisir…",
  shopCounts: SHOP_COUNTS.map((v) => ({ value: v, label: SHOP_COUNT_LABELS[v] })),
  technologies: TECHNOLOGIES.map((v) => ({ value: v, label: TECHNOLOGY_LABELS[v] })),
  message: "Votre projet",
  messageHint: "Votre activité, vos vendeurs, ce que vous attendez de Flowmerce. 20 caractères minimum.",
  privacy: "Vos informations servent uniquement à traiter votre candidature.",
  sending: "Envoi en cours",
  send: "Envoyer ma candidature",
  sentTitle: "Candidature envoyée",
  sentText: "Merci ! Un e-mail de confirmation vient de vous être envoyé. Notre équipe vous contactera prochainement.",
  sendFailed: "Envoi impossible. Réessayez dans quelques minutes.",
  network: "Impossible de contacter le serveur. Vérifiez votre connexion.",
};

export default function PartnerApplyPage() {
  if (!PARTNER_PROGRAM_ENABLED) notFound();
  return (
    <div className="min-h-dvh flex flex-col bg-page text-ink font-sans">
      <SiteHeader />

      <main className="flex-1 flex px-4 sm:px-6 pt-28 pb-16 sm:pt-32 sm:pb-24">
        <div className="w-full max-w-5xl m-auto grid lg:grid-cols-12 gap-10 lg:gap-14">

          <div className="lg:col-span-5">
            <h1 className="text-4xl sm:text-5xl font-extrabold tracking-[-0.03em] leading-[1.05] text-ink">
              Proposez Flowmerce à vos vendeurs.
            </h1>
            <p className="mt-5 text-[15px] text-body leading-relaxed max-w-md">
              Vous éditez une plateforme e-commerce ou une solution de création de boutiques ? Connectez vos
              vendeurs à Flowmerce : ils gèrent leurs retours et sont protégés contre la fraude, sans quitter
              votre plateforme.
            </p>

            <ul className="mt-8 space-y-5 list-none p-0">
              {POINTS.map((p) => {
                const Icon = p.icon;
                return (
                  <li key={p.title} className="flex items-start gap-3">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
                      <Icon size={16} strokeWidth={STROKE} aria-hidden />
                    </span>
                    <span>
                      <span className="block text-[14px] font-bold text-ink">{p.title}</span>
                      <span className="block text-[13px] text-body leading-relaxed">{p.desc}</span>
                    </span>
                  </li>
                );
              })}
            </ul>

            <Link
              href="/docs/developpeurs/partenaires"
              className="mt-8 inline-flex text-sm font-semibold text-brand-ink hover:underline rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              Lire le guide de connexion des plateformes
            </Link>
          </div>

          <div className="lg:col-span-7">
            <PartnerApplyForm t={TEXTS} />
          </div>

        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
