import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { CarrierLogo } from "@/components/delivery/CarrierLogo";
import { whatsappUrl } from "@/lib/contact";
import {
  DELIVERY_PROVIDERS,
  type DeliveryProvider,
  type DeliveryProviderInfo,
} from "@/lib/delivery/providers";
import { HeroWaves } from "@/components/landing/HeroWaves";
import { homeJsonLd, pageMetadata, SITE_NAME, SITE_TAGLINE } from "@/lib/seo";
import { STORE_PLATFORMS } from "@/lib/store-platforms";
import { Check, Mail, MessageCircle, Plus } from "lucide-react";

// Icônes : lucide-react, déjà utilisé par le reste de l'app.
const STROKE = 1.75;

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

// Un seul bouton plein par page : « Rejoindre la liste d’attente ».
const BTN_PRIMARY = `inline-flex items-center justify-center h-12 bg-accent text-accent-ink px-6 rounded-control text-md font-semibold whitespace-nowrap hover:bg-accent-hover active:translate-y-px transition-[background-color,transform] duration-(--dur-short) ${FOCUS}`;

const BTN_QUIET = `inline-flex items-center justify-center gap-2 h-12 bg-paper text-ink px-6 rounded-control text-md font-semibold whitespace-nowrap border border-rule hover:border-edge active:translate-y-px transition-[border-color,transform] duration-(--dur-short) ${FOCUS}`;

// ── Données ───────────────────────────────────────────────────────────────────

type CompatItem = { name: string; logo: DeliveryProviderInfo["logo"]; note?: string };

// Ordre d’affichage. Noms, logos et disponibilité viennent du catalogue.
const CARRIER_ORDER = ["YALIDINE", "ZR_EXPRESS", "NOEST", "GUEPEX"] as const satisfies readonly DeliveryProvider[];

// Ecotrack est une plateforme, pas une société : seule Anderson est citée. Le
// catalogue n’a pas de logo par société Ecotrack, le sien est donc indiqué ici.
const ANDERSON: CompatItem = {
  name: "Anderson",
  logo: { src: "/logos/carriers/images.png", tight: true },
  note: "via Ecotrack",
};

/** Transporteurs affichés : `available: false` dans le catalogue les retire. */
function compatibleCarriers(): CompatItem[] {
  const carriers: CompatItem[] = CARRIER_ORDER.map((p): DeliveryProviderInfo => DELIVERY_PROVIDERS[p])
    .filter((info) => info.available)
    .map((info) => ({ name: info.label, logo: info.logo }));
  const ecotrack: DeliveryProviderInfo = DELIVERY_PROVIDERS.ECOTRACK;
  return ecotrack.available ? [...carriers, ANDERSON] : carriers;
}

const SETUP_STEPS = [
  {
    title: "Connectez votre boutique",
    desc: "Reliez Flowmerce à votre plateforme e-commerce en quelques clics.",
  },
  {
    title: "Définissez vos règles",
    desc: "Délais, motifs acceptés, résolutions autorisées. Vos conditions, écrites une fois.",
  },
  {
    title: "Générez votre clé API",
    desc: "Une clé depuis le tableau de bord, et vos commandes parlent à Flowmerce.",
  },
  {
    title: "Flowmerce prend le relais",
    desc: "Les réclamations arrivent, sont analysées et vous attendent, déjà instruites.",
  },
];

// Le parcours d’une réclamation. Les lignes ont été resserrées pour tenir
// l’écran (gate 58) ; les faits des anciennes tuiles « plateforme » (portail à
// votre marque, approbation automatique, trace en cas de litige) y sont repris.
const FLOW = [
  {
    title: "Le client dépose sa demande",
    desc: "Sur le portail à votre marque, ou via l’API de votre boutique.",
  },
  {
    title: "Données et politique vérifiées",
    desc: "Délai, motif et type de retour, confrontés à votre politique.",
  },
  {
    title: "Niveau de risque calculé",
    desc: "Historique du client et signaux de fraude du réseau Flowmerce.",
  },
  {
    title: "Résolution proposée par l’IA",
    desc: "La réclamation, votre politique et le contexte client, croisés.",
  },
  {
    title: "Validation manuelle ou automatique",
    desc: "Vous arbitrez, ou laissez passer ce qui respecte vos règles.",
  },
  {
    title: "Décision appliquée, client notifié",
    desc: "Par email. Historique horodaté : en cas de litige, la trace existe.",
  },
];

// Décomposition réelle du score : cf. computeFraudScore() dans lib/fraud-score.ts
// réclamations × 5 (max 30) + points des refus (max 40) + (boutiques − 1) × 15 (max 30).
// Les points d’un refus dépendent de son motif, et seuls comptent ceux que la
// boutique peut voir : les siens, et ceux partagés avec l’accord du client
// (lib/refusal-rules.ts). L’exemple : 15 + 3 refus à 10 points + 30 = 75.
const FRAUD_SIGNALS = [
  { label: "3 réclamations enregistrées", value: "+15" },
  { label: "3 refus sans raison, partagés avec accord", value: "+30" },
  { label: "3 boutiques concernées", value: "+30" },
];

// Bornes calées sur les seuils configurables réels (FRAUD_LEVELS dans
// lib/fraud-levels.ts) : 40 strict, 70 équilibré, 85 flexible.
const FRAUD_BANDS = [
  { label: "Faible", range: "0 à 39", tone: "text-risk-low-2" },
  { label: "À surveiller", range: "40 à 70", tone: "text-risk-mid-2" },
  { label: "Alerte", range: "au-delà de 70", tone: "text-risk-high-2" },
];

// Objections réelles d’un marchand qui hésite à brancher Flowmerce sur son
// flux de commandes. Chaque réponse est vérifiable dans le code, la référence
// est indiquée en commentaire.
const FAQ = [
  {
    q: "C’est vraiment gratuit ?",
    // Aucun modèle plan/subscription/billing dans prisma/schema.prisma.
    a: "Oui. Aucun moyen de paiement n’est demandé à l’inscription, et aucune fonctionnalité n’est réservée à une offre payante : le réseau anti-fraude, l’API et le portail client sont ouverts à toutes les boutiques.",
  },
  {
    q: "Les autres boutiques voient-elles mes clients ?",
    // /api/predict ne renvoie que fraud_score_applied: { value, source } ;
    // report-refusal : newFraudScore, distinctVendors et totalRefusals, sans
    // l’effet des refus non partagés des autres boutiques.
    a: "Non. Une boutique ne reçoit qu’un score sur 100, avec le nombre de boutiques et de refus pris en compte. Vos refus ne comptent chez les autres que si le client a accepté le partage. Même dans ce cas, ni votre nom, ni la commande, ni le motif ne leur sont transmis.",
  },
  {
    q: "Un concurrent peut-il signaler mes clients à tort ?",
    // report-refusal : signalement imputable, quota par vendeur, unique
    // vendorId+orderId. L’accord (sharing_consent) est déclaré par le marchand
    // qui signale : Flowmerce ne le vérifie pas auprès du client.
    a: "Son signalement ne compte chez vous que s’il déclare que le client a accepté le partage. Chaque signalement est lié à un marchand et à une commande, compté une seule fois et limité par un quota. Une boutique seule ne peut pas faire dépasser 70 sur 100 à un client. Sans nouveau signalement, un refus ne compte plus après 12 mois.",
  },
  {
    q: "L’IA peut-elle trancher sans mon accord ?",
    // ValidationMode @default(MANUAL) dans prisma/schema.prisma.
    a: "Pas par défaut. À la création de votre compte, chaque réclamation attend votre validation. L’approbation automatique existe, mais c’est un réglage que vous activez vous-même, quand vous avez vu le modèle travailler.",
  },
  {
    q: "Que devient une réclamation si votre modèle est indisponible ?",
    // mlFailed + worker de reprise /api/cron/retry-ml toutes les 10 min.
    a: "Elle est enregistrée quand même, marquée comme non traitée, puis rejouée automatiquement toutes les dix minutes jusqu’à ce que la décision aboutisse. Aucune demande client n’est perdue à cause d’une panne de notre côté.",
  },
];

// Aucun modèle de facturation dans le schéma, aucun quota par marchand :
// « gratuit » et « sans limite de volume » sont exacts au moment d’écrire.
const PRICING_INCLUDES = [
  "Réclamations sans limite de volume",
  "Portail client à votre marque",
  "Clés API et endpoint de décision",
  "Score de risque, refus partagés avec l’accord du client",
  "Politique de retour configurable",
  "Historique horodaté et notifications par email",
];

// Aperçu du tableau de bord : données d’illustration.
const MOCK_ROWS = [
  {
    id: "#REC-4821",
    product: "Veste en cuir, taille M",
    decision: "Échange",
    cls: "bg-accent/10 text-accent",
  },
  {
    id: "#REC-4820",
    product: "Sneakers 42, blanc",
    decision: "Remboursement",
    cls: "bg-paper-3 text-ink",
  },
  {
    id: "#REC-4819",
    product: "Casque Bluetooth, noir",
    decision: "Réparation",
    cls: "bg-risk-mid-2/10 text-risk-mid-2",
  },
];

// ── Sous-composants ───────────────────────────────────────────────────────────

// Logo et nom côte à côte. Le nom est écrit : le logo reste décoratif (alt="").
function CompatRow({ item }: { item: CompatItem }) {
  return (
    <>
      <CarrierLogo logo={item.logo} size={80} />
      <span className="min-w-0">
        <span className="block text-md font-semibold text-ink">{item.name}</span>
        {item.note && <span className="block text-sm text-muted">{item.note}</span>}
      </span>
    </>
  );
}

// Aperçu du tableau de bord, rétabli à la demande du propriétaire. Données
// d’illustration. Construit en attendant une capture réelle, qui le remplace
// sans toucher la mise en page (data-slot="hero").
function DashboardPreview() {
  return (
    <figure
      data-slot="hero"
      data-kind="product"
      data-alt="Capture du tableau de bord Flowmerce : réclamations du mois, temps de décision moyen, fraudes bloquées et dernières réclamations traitées"
      className="m-0 overflow-hidden rounded-card border border-rule bg-paper shadow-card"
    >
      <div className="flex items-center gap-3 border-b border-rule bg-paper-2 px-3 py-2.5">
        <div className="flex shrink-0 gap-1.5" aria-hidden>
          <span className="size-2 rounded-full bg-risk-high-2" />
          <span className="size-2 rounded-full bg-risk-mid-2" />
          <span className="size-2 rounded-full bg-risk-low-2" />
        </div>
        <span className="flex-1 truncate text-center text-xs text-muted">
          flowmerce-dz.com/dashboard
        </span>
        <span className="shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-xs font-semibold text-success">
          Temps réel
        </span>
      </div>

      <div className="p-3 sm:p-4">
        <div className="mb-4 grid grid-cols-3 gap-2 sm:gap-3">
          <div className="rounded-control bg-accent/8 p-2.5">
            <p className="mb-0.5 text-xs leading-tight text-ink-2 hyphens-auto break-words">Réclamations</p>
            <p className="text-lg font-extrabold text-accent num">248</p>
          </div>
          <div className="rounded-control bg-success/8 p-2.5">
            <p className="mb-0.5 text-xs leading-tight text-ink-2 hyphens-auto break-words">Décision moyenne</p>
            <p className="text-lg font-extrabold text-success num">4 sec</p>
          </div>
          <div className="rounded-control bg-risk-high-2/8 p-2.5">
            <p className="mb-0.5 text-xs leading-tight text-ink-2 hyphens-auto break-words">Fraudes</p>
            <p className="text-lg font-extrabold text-risk-high-2 num">14</p>
          </div>
        </div>

        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs font-semibold text-ink">Réclamations récentes</span>
          <span className="text-xs font-semibold text-accent">Voir tout</span>
        </div>

        <ul className="m-0 list-none divide-y divide-rule p-0">
          {MOCK_ROWS.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="min-w-0">
                <span className="block font-mono text-xs text-muted">{row.id}</span>
                <span className="block truncate text-xs font-semibold text-ink">{row.product}</span>
              </span>
              <span
                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${row.cls}`}
              >
                {row.decision}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <figcaption className="sr-only">
        Aperçu du tableau de bord Flowmerce avec des données d’illustration :
        réclamations du mois, temps de décision moyen, fraudes bloquées et
        dernières réclamations traitées.
      </figcaption>
    </figure>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export const metadata: Metadata = pageMetadata({
  title: `${SITE_NAME} : ${SITE_TAGLINE.toLowerCase()}`,
  absoluteTitle: true,
  description:
    "Flowmerce analyse chaque demande de retour avec l’IA, en croisant votre politique, l’historique client et le niveau de risque. Vous gardez la décision finale.",
  path: "/",
});

// `<` échappé : une chaîne du JSON ne peut pas fermer la balise <script>.
const JSON_LD = JSON.stringify(homeJsonLd()).replace(/</g, "\\u003c");

export default function HomePage() {
  return (
    <div className="site min-h-dvh">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON_LD }}
      />
      <SiteHeader />

      <main>
        {/* ── HERO · Stage : le texte sur sept colonnes, l’aperçu sur cinq ── */}
        <section className="relative isolate overflow-x-clip bg-paper-2 pt-(--nav-height)">
          <HeroWaves />
          <div className="frame grid min-h-[calc(100dvh-var(--nav-height))] grid-cols-1 items-center gap-y-12 py-16 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-x-16 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:py-12">
            <div className="fm-enter">
              <h1>
                L’IA recommande,
                <br />
                Vous maîtrisez vos retours.
              </h1>
              <p className="mt-6 max-w-[52ch] text-md text-ink-2 sm:text-lg sm:leading-relaxed">
                Flowmerce analyse automatiquement chaque demande de retour avec
                l’IA, en croisant votre politique, l’historique client et le
                niveau de risque pour proposer la meilleure décision — vous restez
                libre de choisir la décision finale à appliquer.
              </p>
              <div className="mt-10 flex flex-col gap-3 sm:flex-row">
                <Link href="/liste-attente" className={BTN_PRIMARY}>
                  Rejoindre la liste d’attente
                </Link>
                <a href="#etapes" className={BTN_QUIET}>
                  Comment ça marche
                </a>
              </div>
            </div>

            <div className="fm-enter relative [animation-delay:90ms]">
              {/* Cadre décalé : ancre la carte au lieu de la laisser flotter. */}
              <div
                aria-hidden
                className="absolute inset-0 translate-x-3 translate-y-3 rounded-card border border-accent/30 sm:translate-x-5 sm:translate-y-5"
              />
              <div className="relative">
                <DashboardPreview />
              </div>
            </div>
          </div>
        </section>

        {/* ── MISE EN PLACE · Steps ── */}
        <section id="etapes" className="py-(--section-gap)">
          <div className="frame">
            <div className="grid grid-cols-1 gap-y-6 lg:grid-cols-12 lg:items-end lg:gap-x-8">
              <h2 className="lg:col-span-6">Opérationnel en 4 étapes</h2>
              <p className="lead text-ink-2 lg:col-span-5 lg:col-start-8">
                De l’inscription à la première décision automatique.
              </p>
            </div>

            <ol className="steps mt-16 grid list-none grid-cols-1 gap-x-8 gap-y-12 p-0 sm:grid-cols-2 lg:grid-cols-4">
              {SETUP_STEPS.map((s) => (
                <li key={s.title} className="border-t border-ink pt-6">
                  <h3>{s.title}</h3>
                  <p className="mt-3 text-ink-2">{s.desc}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── LE FLUX · Rows, le titre reste en vue pendant que les étapes défilent ── */}
        <section id="flux" className="bg-paper-2 py-(--section-gap-s)">
          <div className="frame grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="lg:col-span-4 lg:sticky lg:top-32 lg:self-start">
              <h2>De la demande à la décision</h2>
              <p className="lead mt-6 text-ink-2">
                Ce que Flowmerce fait avant votre validation.
              </p>
            </div>

            <ol className="list-none m-0 p-0 border-t border-rule lg:col-span-8 lg:col-start-5">
              {FLOW.map((item) => (
                <li
                  key={item.title}
                  className="grid grid-cols-1 gap-y-2 border-b border-rule py-7 md:grid-cols-2 md:gap-x-8"
                >
                  <h3>{item.title}</h3>
                  <p className="text-ink-2 md:pt-1">{item.desc}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── FRAUDE · Split 5 / 6 ── */}
        <section className="py-(--section-gap)">
          <div className="frame grid grid-cols-1 items-center gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="lg:col-span-5">
              <h2>Un colis refusé peut aussi alerter les autres boutiques</h2>
              <p className="lead mt-6 text-ink-2">
                Signalez un refus par l’API ou par les applications Shopify,
                YouCan et WooCommerce. Il compte chez vous, et chez les autres
                boutiques seulement si le client a donné son accord. Un colis
                abîmé, un mauvais produit ou un retard ne le pénalise pas.
              </p>
            </div>

            <div className="rounded-block bg-paper-2 p-8 sm:p-10 lg:col-span-6 lg:col-start-7">
              <div className="flex items-start justify-between gap-6">
                <div className="min-w-0">
                  <p className="text-ink">Client vu par 3 boutiques du réseau</p>
                  <p className="mt-1 text-sm text-muted">amine.k@…</p>
                </div>
                <p className="shrink-0 text-display font-extrabold leading-none tracking-(--tracking-display) text-risk-high-2 num">
                  75
                  <span className="text-title font-semibold text-muted"> / 100</span>
                </p>
              </div>

              {/* Jauge du score : 75 sur 100, seuils à 40 et 70. */}
              <div
                className="relative mt-8 h-2 rounded-full bg-paper-3"
                role="img"
                aria-label="Score de risque : 75 sur 100, au-delà du seuil d’alerte de 70"
              >
                <div className="h-full w-3/4 rounded-full bg-linear-to-r from-risk-low-2 via-risk-mid-2 to-risk-high-2" />
                <span aria-hidden className="absolute -top-1 left-[40%] h-4 w-px bg-ink-2" />
                <span aria-hidden className="absolute -top-1 left-[70%] h-4 w-px bg-ink-2" />
              </div>

              <dl className="mt-4 grid grid-cols-3 gap-4 text-sm">
                {FRAUD_BANDS.map((b) => (
                  <div key={b.label}>
                    <dt className={`font-semibold ${b.tone}`}>{b.label}</dt>
                    <dd className="m-0 text-ink-2 num">{b.range}</dd>
                  </div>
                ))}
              </dl>

              <dl className="mt-8 space-y-3 border-t border-rule pt-6">
                {FRAUD_SIGNALS.map((s) => (
                  <div key={s.label} className="flex items-center justify-between gap-4">
                    <dt className="text-ink-2">{s.label}</dt>
                    <dd className="m-0 shrink-0 font-semibold text-ink num">{s.value}</dd>
                  </div>
                ))}
              </dl>

              <p className="mt-6 border-t border-rule pt-5 text-sm text-ink-2">
                Seuil d’alerte au choix : 40 en mode strict, 70 en équilibré
                (par défaut), 85 en flexible.
              </p>
            </div>
          </div>
        </section>

        {/* ── LA PLATEFORME · Statement ── */}
        <section id="plateforme" className="py-(--section-gap-l)">
          <div className="frame grid grid-cols-1 gap-y-10 border-t border-rule pt-(--section-gap-s) lg:grid-cols-12 lg:gap-x-8">
            <h2 className="max-w-none text-display leading-none lg:col-span-10">
              Votre politique fait loi.
            </h2>
            <p className="lead text-ink-2 lg:col-span-6 lg:col-start-7">
              Conditions par produit, délai ou motif. Aucune décision ne sort du
              cadre que vous avez écrit, y compris en automatique.
            </p>
          </div>
        </section>

        {/* ── DÉVELOPPEURS · Split inversé, le code à gauche ── */}
        <section className="pb-(--section-gap)">
          <div className="frame grid grid-cols-1 items-center gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="lg:order-2 lg:col-span-4 lg:col-start-9">
              <h2>Un seul endpoint. Toute la logique métier.</h2>
              <p className="mt-6 text-ink-2">
                Le formulaire de retour est généré à partir de votre politique
                et embarqué dans votre boutique. Vous n’écrivez aucune règle :
                vous relayez le JSON et vous obtenez la réponse.
              </p>
              <Link
                href="/docs"
                className={`mt-8 inline-flex text-md font-semibold text-accent underline decoration-1 underline-offset-4 hover:text-accent-hover rounded-control ${FOCUS}`}
              >
                Lire la documentation
              </Link>
            </div>

            <div className="overflow-x-auto rounded-block bg-ink p-8 sm:p-12 lg:order-1 lg:col-span-7">
              <pre className="m-0 font-mono text-sm leading-relaxed text-code sm:text-md">
                <code>
                  <span className="font-semibold text-code-verb">POST</span>{" "}
                  <span className="text-paper">/api/v1/returns</span>
                  {"\n\n"}
                  {"{ "}
                  <span className="text-code-key">orderId</span>
                  {": "}
                  <span className="text-code-string">&apos;CMD-1234&apos;</span>
                  {",\n  "}
                  <span className="text-code-key">productId</span>
                  {": "}
                  <span className="text-code-string">&apos;PROD-5678&apos;</span>
                  {",\n  "}
                  <span className="text-code-key">answers</span>
                  {": { "}
                  <span className="text-code-key">reason</span>
                  {": "}
                  <span className="text-code-string">&apos;Produit défectueux&apos;</span>
                  {" }\n}"}
                  {"\n\n"}
                  <span className="text-code-ok">
                    201 {"{ claim_id, status: 'PENDING' }"}
                  </span>
                </code>
              </pre>
            </div>
          </div>
        </section>

        {/* ── BOUTIQUES · Split 5 / 6, une ligne par plateforme ── */}
        <section id="boutiques" className="bg-paper-2 py-(--section-gap-s)">
          <div className="frame grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="lg:col-span-5">
              <h2>Compatible avec votre boutique</h2>
              <p className="lead mt-6 text-ink-2">
                Installez l’application Flowmerce sur votre plateforme et
                reliez-la à votre compte.
              </p>
              {/* Inscription fermée : la liste d’attente est la seule entrée. */}
              <Link href="/liste-attente" className={`mt-10 ${BTN_QUIET}`}>
                Rejoindre la liste d’attente
              </Link>
            </div>

            <div className="lg:col-span-6 lg:col-start-7">
              <ul className="m-0 list-none border-t border-rule p-0">
                {STORE_PLATFORMS.map((item) => (
                  <li key={item.name} className="flex items-center gap-4 border-b border-rule py-4">
                    <CompatRow item={item} />
                  </li>
                ))}
              </ul>
              <p className="mt-6 text-ink-2">
                Autre site ?{" "}
                <Link
                  href="/docs/developpeurs"
                  className={`font-semibold text-accent underline decoration-1 underline-offset-4 hover:text-accent-hover rounded-control ${FOCUS}`}
                >
                  Connectez-le avec l’API.
                </Link>
              </p>
            </div>
          </div>
        </section>

        {/* ── TRANSPORTEURS · une rangée de cinq, 3 + 2 sur tablette ── */}
        <section id="transporteurs" className="py-(--section-gap-s)">
          <div className="frame">
            <div className="grid grid-cols-1 gap-y-6 lg:grid-cols-12 lg:items-end lg:gap-x-8">
              <h2 className="lg:col-span-6">Compatible avec vos transporteurs</h2>
              <p className="lead text-ink-2 lg:col-span-5 lg:col-start-8">
                Flowmerce retrouve le colis de votre client, puis crée l’échange
                ou le renvoi chez votre transporteur, après votre confirmation.
              </p>
            </div>

            <ul className="m-0 mt-12 grid list-none grid-cols-1 gap-x-8 gap-y-6 p-0 md:grid-cols-3 md:gap-y-10 xl:grid-cols-5">
              {compatibleCarriers().map((item) => (
                <li key={item.name} className="flex items-center gap-4">
                  <CompatRow item={item} />
                </li>
              ))}
            </ul>

            <Link href="/contact" className={`mt-12 ${BTN_QUIET}`}>
              Demander un autre transporteur
            </Link>
          </div>
        </section>

        {/* ── FAQ · Rows, accordéon natif `<details>` : aucun JS ── */}
        <section id="faq" className="bg-paper-2 py-(--section-gap-s)">
          <div className="frame grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="lg:col-span-4">
              <h2>Questions fréquentes</h2>
              <p className="lead mt-6 text-ink-2">
                Ce que les marchands demandent avant de brancher Flowmerce sur
                leurs commandes.
              </p>

              {/* Second canal : le formulaire d’inscription ne convient pas à
                  quelqu’un qui a encore une question. */}
              <p className="mt-10 text-ink-2">Une question qui n’est pas ici ?</p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Link href="/contact" className={BTN_QUIET}>
                  <Mail size={18} strokeWidth={STROKE} aria-hidden />
                  Nous écrire
                </Link>
                {whatsappUrl && (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={BTN_QUIET}
                  >
                    <MessageCircle size={18} strokeWidth={STROKE} aria-hidden />
                    WhatsApp
                  </a>
                )}
              </div>
            </div>

            <div className="border-t border-rule lg:col-span-7 lg:col-start-6">
              {FAQ.map((item) => (
                <details key={item.q} className="group border-b border-rule">
                  <summary
                    className={`flex cursor-pointer list-none items-start justify-between gap-6 py-7 text-title font-semibold leading-snug text-ink [&::-webkit-details-marker]:hidden rounded-control ${FOCUS}`}
                  >
                    {item.q}
                    <Plus
                      size={22}
                      strokeWidth={2}
                      aria-hidden
                      className="mt-1 shrink-0 text-accent transition-transform duration-(--dur-short) group-open:rotate-45"
                    />
                  </summary>
                  <p className="max-w-[65ch] pb-7 text-ink-2">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ── TARIFS · la clôture : l’offre et l’action, sur l’encre ── */}
        <section id="tarifs" className="bg-ink py-(--section-gap-s) text-paper">
          <div className="frame grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:gap-x-8">
            <div className="lg:col-span-6">
              <h2 className="text-paper">Reprenez la main sur vos retours.</h2>
              <p className="mt-10 font-display text-display font-extrabold leading-none tracking-(--tracking-display) text-paper">
                Gratuit
              </p>
              <p className="lead mt-4 text-on-ink">
                0 DA par mois, sans carte bancaire et sans engagement.
              </p>
              <div className="mt-10 flex flex-col gap-3 sm:flex-row">
                <Link href="/liste-attente" className={BTN_PRIMARY}>
                  Rejoindre la liste d’attente
                </Link>
                <Link
                  href="/auth/login"
                  className={`inline-flex h-12 items-center justify-center whitespace-nowrap rounded-control border border-rule-on-ink px-6 text-md font-semibold text-paper transition-[border-color,transform] duration-(--dur-short) hover:border-on-ink active:translate-y-px ${FOCUS}`}
                >
                  Se connecter
                </Link>
              </div>
            </div>

            <ul className="m-0 list-none border-t border-rule-on-ink p-0 lg:col-span-5 lg:col-start-8 lg:self-end">
              {PRICING_INCLUDES.map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-3 border-b border-rule-on-ink py-4 text-md text-paper"
                >
                  <Check
                    size={18}
                    strokeWidth={2.25}
                    aria-hidden
                    className="mt-1 shrink-0 text-code-string"
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
