import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import Image from "next/image";
import Link from "next/link";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";

export const metadata: Metadata = pageMetadata({
  title: "À propos de nous",
  description:
    "Flowmerce est construit par deux co-fondateurs diplômés en informatique, du modèle de fraude à l’API, pour l’e-commerce algérien.",
  path: "/a-propos",
});

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const BTN_PRIMARY = `inline-flex items-center justify-center h-12 bg-accent text-accent-ink px-6 rounded-control text-md font-semibold whitespace-nowrap hover:bg-accent-hover active:translate-y-px transition-[background-color,transform] duration-(--dur-short) ${FOCUS}`;

const BTN_QUIET = `inline-flex items-center justify-center h-12 bg-paper text-ink px-6 rounded-control text-md font-semibold whitespace-nowrap border border-rule hover:border-edge active:translate-y-px transition-[border-color,transform] duration-(--dur-short) ${FOCUS}`;

// Photos fournies par l'équipe, réduites à 192 px (affichées en 64 px, 3x).
const FOUNDERS = [
  {
    name: "Salim Fardeheb",
    photo: "/team/salim-fardeheb.jpg",
  },
  {
    name: "Salah Eddine Kaddour",
    photo: "/team/salah-eddine-kaddour.jpg",
  },
];

const DEGREE = "Diplômé d’un master en informatique, Systèmes d’information et données";

const SKILLS = [
  {
    title: "Gestion de projet",
    desc: "Méthodologie Scrum (Scrum Master), planification en sprints, backlog produit.",
  },
  {
    title: "Machine learning",
    desc: "scikit-learn, feature engineering, gestion du déséquilibre de classes, évaluation des modèles (précision et rappel en contexte de fraude).",
  },
  {
    title: "Backend",
    desc: "FastAPI (Python), architecture API REST, déploiement de modèles ML en production.",
  },
  {
    title: "Base de données",
    desc: "PostgreSQL, Prisma ORM, conception de schéma multi-tenant.",
  },
  {
    title: "Infrastructure et MLOps",
    desc: "Hébergement des modèles (Hugging Face Hub), déploiement (Render), stockage (Supabase Storage).",
  },
  {
    title: "Sécurité",
    desc: "Authentification, gestion des accès multi-tenant, URLs signées.",
  },
  {
    title: "Domaine métier",
    desc: "Connaissance du paiement à la livraison et de l’e-commerce algérien, règles de fraude propres au marché.",
  },
];

export default function AboutPage() {
  return (
    <div className="site min-h-dvh">
      <SiteHeader />

      <main>
        {/* ── Ouverture : le titre à gauche, les deux fondateurs à droite ── */}
        <section className="bg-paper-2 pt-[calc(var(--nav-height)+var(--section-gap-s))] pb-(--section-gap-s)">
          <div className="frame grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="min-w-0 lg:col-span-7">
              <h1 className="break-words">
                Une équipe fondatrice technique, polyvalente sur l’ensemble du projet.
              </h1>
              <p className="lead mt-6 text-ink-2">
                Deux co-fondateurs qui construisent Flowmerce de bout en bout,
                du modèle de fraude à l’API.
              </p>
            </div>

            <ul className="m-0 list-none self-end border-t border-rule p-0 lg:col-span-5">
              {FOUNDERS.map((f) => (
                <li key={f.name} className="flex items-center gap-5 border-b border-rule py-6">
                  <Image
                    src={f.photo}
                    alt={`Portrait de ${f.name}`}
                    width={64}
                    height={64}
                    className="size-16 shrink-0 rounded-full bg-paper-3 object-cover"
                  />
                  <div className="min-w-0">
                    <h2 className="text-title">{f.name}</h2>
                    <p className="mt-1 text-sm text-ink-2">Co-fondateur</p>
                    <p className="mt-1 text-sm text-muted">{DEGREE}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ── Compétences : rangées, comme le flux de la page d'accueil ── */}
        <section className="py-(--section-gap)">
          <div className="frame grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="lg:col-span-4 lg:sticky lg:top-32 lg:self-start">
              <h2>Ce que nous couvrons à deux</h2>
              <p className="lead mt-6 text-ink-2">
                Chaque brique de Flowmerce est conçue et maintenue par l’équipe.
              </p>
            </div>

            <ul className="m-0 list-none border-t border-rule p-0 lg:col-span-8 lg:col-start-5">
              {SKILLS.map((s) => (
                <li
                  key={s.title}
                  className="grid grid-cols-1 gap-y-2 border-b border-rule py-7 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-x-8"
                >
                  <h3>{s.title}</h3>
                  <p className="text-ink-2 md:pt-1">{s.desc}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ── Suite : l'équipe grandira avec l'activité ── */}
        <section className="bg-paper-2 py-(--section-gap-s)">
          <div className="frame grid grid-cols-1 gap-y-10 lg:grid-cols-12 lg:gap-x-8">
            <div className="min-w-0 lg:col-span-7">
              <h2>Une équipe resserrée, pour commencer.</h2>
              <p className="lead mt-6 text-ink-2">
                L’équipe est volontairement réduite pendant la phase initiale, pour
                limiter les charges fixes. Le renfort commercial, support et DevOps
                est prévu au rythme de la croissance de l’activité.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3 lg:col-span-5 lg:justify-end">
              <Link href="/liste-attente" className={BTN_PRIMARY}>
                Rejoindre la liste d’attente
              </Link>
              <Link href="/contact" className={BTN_QUIET}>
                Nous écrire
              </Link>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
