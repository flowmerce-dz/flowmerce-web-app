import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";

// /api, /dashboard et /admin sont interdits d'exploration : rien à indexer,
// et le dashboard comme l'admin redirigent de toute façon vers la connexion.
//
// /auth, /invite et /return ne sont volontairement PAS interdits ici : ils
// portent un `noindex` (métadonnées). Une page interdite dans robots.txt n'est
// jamais lue, Google ne voit donc pas son noindex et peut indexer l'URL seule
// si un lien y mène (le bouton « Se connecter » de la barre de navigation).
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/dashboard", "/admin"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
