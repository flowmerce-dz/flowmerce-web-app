// lib/seo.ts — Flowmerce
//
// Référencement des pages publiques : domaine canonique, métadonnées par page
// et données structurées de l'accueil.
//
// Le domaine canonique est fixe, indépendant de l'environnement : une
// prévisualisation Vercel ou un poste local doivent tous désigner la
// production comme version de référence. La production sert le `www`
// (flowmerce-dz.com redirige en 308 vers www.flowmerce-dz.com).

import type { Metadata } from "next";
import { CONTACT, SOCIALS } from "@/lib/contact";
import { PARTNER_PROGRAM_ENABLED, PARTNER_PROGRAM_PATHS } from "@/lib/partner-program";

export const SITE_URL = "https://www.flowmerce-dz.com";
export const SITE_HOST = new URL(SITE_URL).host;
export const SITE_NAME = "Flowmerce";
export const SITE_TAGLINE = "Gestion intelligente des retours";

const SITE_PATHS = [
  "/",
  "/a-propos",
  "/contact",
  "/liste-attente",
  "/docs",
  "/docs/developpeurs",
] as const;

type PublicPath = (typeof SITE_PATHS)[number] | (typeof PARTNER_PROGRAM_PATHS)[number];

/**
 * Pages publiques à indexer, dans l'ordre du sitemap. Les pages du programme
 * partenaires n'y figurent que s'il est ouvert (lib/partner-program.ts).
 */
export const PUBLIC_PATHS: readonly PublicPath[] = PARTNER_PROGRAM_ENABLED
  ? [...SITE_PATHS, ...PARTNER_PROGRAM_PATHS]
  : SITE_PATHS;

/**
 * Métadonnées d'une page publique : titre (complété par le modèle
 * « %s | Flowmerce » du layout racine), description, canonique, Open Graph
 * et carte Twitter.
 *
 * `openGraph` et `twitter` sont repris en entier ici, image comprise : Next
 * fusionne les métadonnées de façon superficielle, un objet `openGraph` de
 * page remplace donc celui du layout, et l'image du fichier
 * `app/opengraph-image.tsx` ne lui est plus transmise.
 */
export function pageMetadata({
  title,
  description,
  path,
  absoluteTitle = false,
}: {
  title: string;
  description: string;
  path: PublicPath;
  /** Titre affiché tel quel, sans le suffixe « | Flowmerce ». */
  absoluteTitle?: boolean;
}): Metadata {
  const fullTitle = absoluteTitle ? title : `${title} | ${SITE_NAME}`;
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      locale: "fr_DZ",
      url: path,
      title: fullTitle,
      description,
      images: [OG_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
      images: [OG_IMAGE.url],
    },
  };
}

/** Image de partage par défaut, servie par app/opengraph-image.tsx. */
export const OG_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: `${SITE_NAME} : ${SITE_TAGLINE.toLowerCase()}`,
};

/** Pages privées ou à jeton : jamais indexées, liens non suivis. */
export const NOINDEX: Metadata["robots"] = { index: false, follow: false };

const LINKEDIN_URL = SOCIALS.find((s) => s.name === "LinkedIn")?.url;

/**
 * JSON-LD de l'accueil : l'organisation et le logiciel. Uniquement des faits
 * présents sur le site (nom, contact, page LinkedIn, offre gratuite à 0 DA
 * affichée dans la section Tarifs). Ni note, ni avis.
 */
export function homeJsonLd() {
  const orgId = `${SITE_URL}/#organization`;
  const phone = `+${CONTACT.whatsapp.replace(/\D/g, "")}`;

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": orgId,
        name: SITE_NAME,
        url: SITE_URL,
        logo: {
          "@type": "ImageObject",
          url: `${SITE_URL}/logo-mark.png`,
          width: 128,
          height: 128,
        },
        description:
          "Décisions de retour automatisées, et un réseau anti-fraude partagé entre boutiques algériennes.",
        email: CONTACT.email,
        ...(LINKEDIN_URL ? { sameAs: [LINKEDIN_URL] } : {}),
        contactPoint: {
          "@type": "ContactPoint",
          contactType: "customer support",
          email: CONTACT.email,
          telephone: phone,
          areaServed: "DZ",
          availableLanguage: "French",
        },
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${SITE_URL}/#software`,
        name: SITE_NAME,
        url: SITE_URL,
        description:
          "Flowmerce analyse chaque demande de retour avec l’IA, en croisant votre politique, l’historique client et le niveau de risque, et vous laisse la décision finale.",
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        inLanguage: "fr",
        publisher: { "@id": orgId },
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "DZD",
          description: "0 DA par mois, sans carte bancaire et sans engagement.",
        },
      },
    ],
  };
}
