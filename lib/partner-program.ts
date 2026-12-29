// lib/partner-program.ts — Flowmerce
//
// Programme « partenaires » destiné aux entreprises externes : page publique
// de candidature, guide de connexion des plateformes et candidatures dans
// l'admin. Le programme est masqué : le code reste en place, mais ces pages
// répondent 404, l'API de candidature aussi, et aucun lien n'y mène plus.
//
// Ce que la constante NE touche PAS : la connexion des apps Shopify, YouCan et
// WooCommerce (lib/partners, /connect/*, /api/partners/*,
// /dashboard/applications) ni /espace-partenaire, qui sert à générer le
// secret des apps (accessible par son adresse directe, non indexé).
//
// Pour rouvrir le programme : passer la constante à `true`, puis déployer.
// Rien d'autre à modifier : les pages, l'API, les liens (pied de page,
// documentation, sitemap) et l'onglet « Demandes » de l'admin reviennent
// d'eux-mêmes. Les tests du programme tournent déjà avec la valeur `true`.

export const PARTNER_PROGRAM_ENABLED: boolean = false;

/** Pages publiques du programme, retirées du sitemap quand il est masqué. */
export const PARTNER_PROGRAM_PATHS = [
  "/docs/developpeurs/partenaires",
  "/devenir-partenaire",
] as const;
